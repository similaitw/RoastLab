import {
  CHANNELS,
  EventName,
  PROTOCOL_VERSION,
  parseMessage,
  type Ack,
  type Channel,
  type Command,
  type ErrorMessage,
  type Event,
  type Hello,
  type HistoryRequest,
  type Message,
  type RecordMessage,
  type Sample,
  type SensorFault,
  type Status,
} from '@roastlab/protocol';
import { applyEvent, initialTimeline, startMonitor, type RoastTimeline } from '@roastlab/roast-engine';
import {
  createRandom,
  DEFAULT_PARAMS,
  MODEL_STEP_MS,
  preheatedState,
  readSensor,
  stepThermal,
  type Phase,
  type ThermalParams,
  type ThermalState,
} from './thermal';

/** 故障注入。時間皆為批次經過毫秒，區間為 [from_ms, to_ms)。 */
export type Fault =
  | { kind: 'sensor'; channel: Channel; fault: SensorFault; from_ms: number; to_ms: number }
  /** 傳輸中斷：仍寫入 SD，但不即時送出，可由補傳取回。 */
  | { kind: 'transport_drop'; from_ms: number; to_ms: number }
  /** 每筆即時資料送兩次。 */
  | { kind: 'duplicate'; from_ms: number; to_ms: number }
  /** 相鄰兩筆即時資料對調順序。 */
  | { kind: 'reorder'; from_ms: number; to_ms: number }
  /** SD 寫入失敗：即時仍送出，但不在紀錄中；status 顯示儲存異常。 */
  | { kind: 'storage_failure'; from_ms: number; to_ms: number };

export interface DeviceOptions {
  seed?: number;
  bootId?: string;
  sampleIntervalMs?: number;
  statusIntervalMs?: number;
  faults?: Fault[];
  thermal?: Partial<ThermalParams>;
  /** 初始火力 % */
  power?: number;
}

const HISTORY_CHUNK_SIZE = 100;
const IDEMPOTENCY_LIMIT = 256;

/**
 * 虛擬裝置：行為比照 ESP32 主控（時間、序號、事件的權威來源），輸出皆為協定訊息。
 * 時間只由 advance() 推進，與真實時鐘無關，因此結果可重現。
 */
export class VirtualDevice {
  readonly bootId: string;
  private readonly random: () => number;
  private readonly params: ThermalParams;
  private readonly sampleIntervalMs: number;
  private readonly statusIntervalMs: number;
  private readonly faults: Fault[];

  private thermal: ThermalState = preheatedState();
  private phase: Phase = 'empty';
  private power: number;
  private modelClockMs = 0;
  /** 尚未滿一個模型步長的累積時間，避免非整數倍推進時漂移。 */
  private pendingMs = 0;

  private sessionCount = 0;
  private sessionId: string | null = null;
  private sessionStartMs = 0;
  private nextSeq = 0;
  private timeline: RoastTimeline = initialTimeline();
  private nextSampleMs = 0;
  private nextStatusMs = 0;

  /** 模擬 SD 卡紀錄（僅目前批次）。 */
  private storage: RecordMessage[] = [];
  private readonly acks = new Map<string, Ack>();
  private pendingReorder: RecordMessage | null = null;

  constructor(options: DeviceOptions = {}) {
    const seed = options.seed ?? 1;
    this.random = createRandom(seed);
    this.bootId = options.bootId ?? `sim-boot-${seed}`;
    this.params = { ...DEFAULT_PARAMS, ...options.thermal };
    this.sampleIntervalMs = options.sampleIntervalMs ?? 500;
    this.statusIntervalMs = options.statusIntervalMs ?? 5_000;
    this.faults = options.faults ?? [];
    this.power = options.power ?? 70;
  }

  get state(): RoastTimeline['state'] {
    return this.timeline.state;
  }

  get currentSessionId(): string | null {
    return this.sessionId;
  }

  /** 批次經過時間；未開始批次時為 0。 */
  get elapsedMs(): number {
    return this.sessionId === null ? 0 : this.modelClockMs - this.sessionStartMs;
  }

  /** 豆體真實溫度（僅供腳本判斷，不會出現在協定訊息）。 */
  get truth(): Readonly<ThermalState> {
    return this.thermal;
  }

  hello(): Hello {
    return {
      v: PROTOCOL_VERSION,
      type: 'hello',
      boot_id: this.bootId,
      device: { model: 'roastlab-simulator', firmware: '0.1.0', simulated: true },
      protocol_versions: [PROTOCOL_VERSION],
      channels: [...CHANNELS],
      transports: ['wifi', 'usb'],
      sample_interval_ms: this.sampleIntervalMs,
    };
  }

  status(): Status {
    const faults = this.activeSensorFaults();
    const storageOk = !this.isFaultActive('storage_failure');
    return {
      v: PROTOCOL_VERSION,
      type: 'status',
      boot_id: this.bootId,
      session_id: this.sessionId,
      state: this.timeline.state,
      last_seq: this.nextSeq > 0 ? this.nextSeq - 1 : null,
      storage: { ok: storageOk, free_bytes: storageOk ? 8 * 1024 ** 3 : null },
      ...(Object.keys(faults).length > 0 ? { faults } : {}),
    };
  }

  /** 推進模擬時間，回傳此期間要即時送出的訊息。 */
  advance(ms: number): Message[] {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`無效推進時間 ${ms}`);
    const out: Message[] = [];
    this.pendingMs += ms;
    while (this.pendingMs >= MODEL_STEP_MS) {
      this.pendingMs -= MODEL_STEP_MS;
      // 先處理目前時刻到期的取樣，再推進模型；樣本時間因此精確落在 0、500、1000… ms
      if (this.sessionId !== null) {
        const elapsed = this.elapsedMs;
        if (elapsed >= this.nextSampleMs) {
          this.nextSampleMs += this.sampleIntervalMs;
          out.push(...this.emit(this.recordSample(elapsed)));
        }
        if (elapsed >= this.nextStatusMs) {
          this.nextStatusMs += this.statusIntervalMs;
          out.push(this.status());
        }
      }
      this.thermal = stepThermal(this.thermal, { phase: this.phase, power: this.power }, this.params);
      this.modelClockMs += MODEL_STEP_MS;
    }
    return out;
  }

  /** 處理收到的任意輸入（已 JSON 解析），回覆給發送端的訊息，以及需廣播的即時訊息。 */
  receive(input: unknown): { replies: Message[]; broadcast: Message[] } {
    const parsed = parseMessage(input);
    if (!parsed.ok) return { replies: [this.error(parsed.code, parsed.detail, null)], broadcast: [] };
    const m = parsed.message;
    if (m.type === 'command') return this.handleCommand(m);
    if (m.type === 'history_request') return { replies: this.handleHistory(m), broadcast: [] };
    return { replies: [this.error('invalid_message', `裝置不接受 ${m.type}`, null)], broadcast: [] };
  }

  private handleCommand(cmd: Command): { replies: Message[]; broadcast: Message[] } {
    const prior = this.acks.get(cmd.request_id);
    if (prior) return { replies: [{ ...prior, replayed: true }], broadcast: [] };

    const result = this.execute(cmd);
    this.acks.set(cmd.request_id, result.ack);
    if (this.acks.size > IDEMPOTENCY_LIMIT) this.acks.delete(this.acks.keys().next().value!);
    return { replies: [result.ack], broadcast: result.ack.ok ? [...result.broadcast, this.status()] : [] };
  }

  private execute(cmd: Command): { ack: Ack; broadcast: Message[] } {
    const fail = (error: string) => ({ ack: this.ack(cmd, false, null, error), broadcast: [] });

    if (cmd.action === 'start_monitor') {
      const r = startMonitor(this.timeline);
      if (!r.ok) return fail(r.reason);
      this.sessionCount++;
      this.sessionId = `${this.bootId}-s${this.sessionCount}`;
      this.sessionStartMs = this.modelClockMs;
      this.nextSeq = 0;
      this.nextSampleMs = 0;
      this.nextStatusMs = 0;
      this.storage = [];
      this.timeline = r.timeline;
      return { ack: this.ack(cmd, true, null, null), broadcast: [] };
    }

    if (cmd.session_id !== this.sessionId) return fail(`unknown_session：目前批次為 ${this.sessionId ?? '無'}`);

    if (cmd.action === 'reset') {
      if (this.timeline.state !== 'DONE') return fail(`僅完成後可重設，目前為 ${this.timeline.state}`);
      this.timeline = initialTimeline();
      this.sessionId = null;
      return { ack: this.ack(cmd, true, null, null), broadcast: [] };
    }

    const name = EventName.safeParse(cmd.params.event);
    if (!name.success) return fail(`未知事件 ${JSON.stringify(cmd.params.event)}`);
    const rawValue = cmd.params.value;
    if (rawValue !== undefined && rawValue !== null && typeof rawValue !== 'number') return fail('value 必須為數字或 null');
    const value = (rawValue as number | null | undefined) ?? null;

    const elapsed = this.elapsedMs;
    const r = applyEvent(this.timeline, { event: name.data, elapsed_ms: elapsed, value });
    if (!r.ok) return fail(r.reason);
    this.timeline = r.timeline;
    this.applyPhysical(name.data, value);

    const event: Event = {
      v: PROTOCOL_VERSION,
      type: 'event',
      boot_id: this.bootId,
      session_id: this.sessionId!,
      seq: this.nextSeq++,
      elapsed_ms: elapsed,
      event: name.data,
      value,
      source: cmd.params.source === 'auto' ? 'auto' : 'manual',
      request_id: cmd.request_id,
    };
    this.store(event);
    return { ack: this.ack(cmd, true, event.seq, null), broadcast: this.emit(event) };
  }

  private applyPhysical(event: EventName, value: number | null): void {
    if (event === 'CHARGE') {
      this.phase = 'beans';
      this.thermal = { ...this.thermal, bean: this.params.ambient };
    } else if (event === 'DROP') {
      this.phase = 'dropped';
    } else if (event === 'POWER' && value !== null) {
      this.power = value;
    }
  }

  private handleHistory(req: HistoryRequest): Message[] {
    if (req.boot_id !== this.bootId || req.session_id !== this.sessionId) {
      return [this.error('unknown_session', `無 ${req.boot_id}/${req.session_id} 的紀錄`, req.request_id)];
    }
    const records = this.storage.filter((r) => r.seq > req.after_seq);
    const out: Message[] = [];
    for (let i = 0; i < records.length; i += HISTORY_CHUNK_SIZE) {
      out.push({
        v: PROTOCOL_VERSION,
        type: 'history_chunk',
        request_id: req.request_id,
        records: records.slice(i, i + HISTORY_CHUNK_SIZE),
      });
    }
    const lastSeq = this.nextSeq > 0 ? this.nextSeq - 1 : null;
    const stored = new Set(this.storage.map((r) => r.seq));
    const missing: [number, number][] = [];
    for (let s = req.after_seq + 1; lastSeq !== null && s <= lastSeq; s++) {
      if (stored.has(s)) continue;
      const tail = missing[missing.length - 1];
      if (tail && tail[1] === s - 1) tail[1] = s;
      else missing.push([s, s]);
    }
    out.push({ v: PROTOCOL_VERSION, type: 'history_end', request_id: req.request_id, last_seq: lastSeq, missing });
    return out;
  }

  private recordSample(elapsed: number): Sample {
    const faults = this.activeSensorFaults(elapsed);
    const read = (ch: Channel, value: number) => (faults[ch] ? null : readSensor(value, this.random));
    const sample: Sample = {
      v: PROTOCOL_VERSION,
      type: 'sample',
      boot_id: this.bootId,
      session_id: this.sessionId!,
      seq: this.nextSeq++,
      elapsed_ms: elapsed,
      bt: read('bt', this.thermal.probe),
      et: read('et', this.thermal.et),
      xt: read('xt', this.thermal.xt),
      ...(Object.keys(faults).length > 0 ? { faults } : {}),
    };
    this.store(sample);
    return sample;
  }

  private store(record: RecordMessage): void {
    if (!this.isFaultActive('storage_failure', record.elapsed_ms)) this.storage.push(record);
  }

  /** 套用傳輸類故障後的即時輸出。 */
  private emit(record: RecordMessage): Message[] {
    const t = record.elapsed_ms;
    if (this.isFaultActive('transport_drop', t)) return [];
    if (this.isFaultActive('reorder', t)) {
      if (!this.pendingReorder) {
        this.pendingReorder = record;
        return [];
      }
      const pair = [record, this.pendingReorder];
      this.pendingReorder = null;
      return pair;
    }
    const flushed: Message[] = this.pendingReorder ? [this.pendingReorder] : [];
    this.pendingReorder = null;
    const copies = this.isFaultActive('duplicate', t) ? 2 : 1;
    return [...flushed, ...Array.from({ length: copies }, () => record)];
  }

  private isFaultActive(kind: Fault['kind'], t = this.elapsedMs): boolean {
    return this.faults.some((f) => f.kind === kind && t >= f.from_ms && t < f.to_ms);
  }

  private activeSensorFaults(t = this.elapsedMs): Partial<Record<Channel, SensorFault>> {
    const out: Partial<Record<Channel, SensorFault>> = {};
    for (const f of this.faults) {
      if (f.kind === 'sensor' && t >= f.from_ms && t < f.to_ms) out[f.channel] = f.fault;
    }
    return out;
  }

  private ack(cmd: Command, ok: boolean, eventSeq: number | null, error: string | null): Ack {
    return {
      v: PROTOCOL_VERSION,
      type: 'ack',
      request_id: cmd.request_id,
      ok,
      event_seq: eventSeq,
      session_id: this.sessionId,
      error,
      replayed: false,
    };
  }

  private error(code: ErrorMessage['code'], message: string, requestId: string | null): ErrorMessage {
    return { v: PROTOCOL_VERSION, type: 'error', code, message, request_id: requestId };
  }
}
