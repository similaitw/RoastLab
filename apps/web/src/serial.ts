import {
  EventName,
  PROTOCOL_VERSION,
  parseMessage,
  type Ack,
  type Command,
  type Event,
  type Hello,
  type Message,
  type RecordMessage,
  type Sample,
  type SensorFault,
  type Status,
} from '@roastlab/protocol';
import { applyEvent, initialTimeline, startMonitor, type RoastTimeline } from '@roastlab/roast-engine';
import type { SocketLike } from './client';

export interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface WebSerialNavigator {
  serial?: {
    requestPort: () => Promise<SerialPortLike>;
  };
}

export interface V04ParseResult {
  ambient: number | null;
  bt: number | null;
  fault?: SensorFault;
  raw: string;
}

export interface SerialSnapshot {
  portState: 'disconnected' | 'connecting' | 'connected';
  lastRawLine: string | null;
  liveBt: number | null;
  liveAmbient: number | null;
  liveFault: SensorFault | null;
  errorText: string | null;
  rxCount: number;
}

/**
 * 解析 ESP32 V0.4 韌體 READ 回傳格式：`28.19,-1.00,20.00`
 * - 第 1 欄：晶片冷端參考溫度
 * - 第 2 欄：未使用通道（常為 -1.00，忽略）
 * - 第 3 欄：BT 豆溫（MAX31855 GPIO27）
 */
export function parseV04ReadLine(line: string): V04ParseResult | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  const parts = trimmed.split(',').map((s) => s.trim());
  const ambPart = parts[0];
  const btPart = parts[2];
  if (ambPart === undefined || btPart === undefined || btPart === '') return null;

  const amb = Number(ambPart);
  const ambient = Number.isFinite(amb) ? amb : null;
  const btRaw = Number(btPart);

  if (!Number.isFinite(btRaw)) {
    return { ambient, bt: null, fault: 'no_response', raw: trimmed };
  }
  if (btRaw <= -1 || btRaw < -50 || btRaw > 500) {
    const fault: SensorFault = btRaw <= -1 ? 'open' : 'out_of_range';
    return { ambient, bt: null, fault, raw: trimmed };
  }
  return { ambient, bt: btRaw, raw: trimmed };
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

/**
 * Web Serial 直接連線控制器（保留 ESP32 V0.4 韌體，免重燒）：
 * - USB 115200 baud，每 500ms 自動送出 `READ\n`
 * - 解析第三欄 BT 豆溫，轉發為標準 @roastlab/protocol 訊息供 DeviceClient、uPlot 與 IndexedDB 使用
 */
export class WebSerialController {
  readonly baudRate = 115200;
  readonly pollIntervalMs = 500;

  private snap: SerialSnapshot = {
    portState: 'disconnected',
    lastRawLine: null,
    liveBt: null,
    liveAmbient: null,
    liveFault: null,
    errorText: null,
    rxCount: 0,
  };

  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private socket: SerialSocket | null = null;
  private readonly listeners = new Set<() => void>();

  private readonly bootId = `esp32-v04-${Date.now().toString(36)}`;
  private sessionCount = 0;
  private sessionId: string | null = null;
  private sessionStartPerfMs = 0;
  private nextSeq = 0;
  private timeline: RoastTimeline = initialTimeline();
  private storage: RecordMessage[] = [];
  private readonly acks = new Map<string, Ack>();
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  get snapshot(): SerialSnapshot {
    return this.snap;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async requestAndConnect(customPort?: SerialPortLike): Promise<boolean> {
    if (this.snap.portState === 'connecting' || this.snap.portState === 'connected') return true;
    this.updateSnap({ portState: 'connecting', errorText: null });

    try {
      const nav = (typeof navigator !== 'undefined' ? navigator : {}) as unknown as WebSerialNavigator;
      if (!customPort && !nav.serial) {
        throw new Error('此瀏覽器不支援 Web Serial API，請使用電腦版 Chrome 或 Edge 開啟');
      }
      const port = customPort ?? (await nav.serial!.requestPort());
      await port.open({ baudRate: this.baudRate });
      this.port = port;
      this.writer = port.writable ? port.writable.getWriter() : null;
      this.updateSnap({ portState: 'connected', errorText: null });

      this.socket?.openNow();
      this.deliver([this.hello(), this.status()]);
      void this.readLoop();
      this.startPolling();
      return true;
    } catch (e) {
      const msg = (e as Error).message || String(e);
      // 使用者取消選擇連接埠時不顯示紅字錯誤
      const cancelled = /No port selected|cancelled|aborted/i.test(msg);
      this.updateSnap({ portState: 'disconnected', errorText: cancelled ? null : msg });
      return false;
    }
  }

  async disconnectPort(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    try {
      await this.reader?.cancel();
    } catch {
      // ignore
    }
    try {
      this.writer?.releaseLock();
    } catch {
      // ignore
    }
    try {
      await this.port?.close();
    } catch {
      // ignore
    }
    this.reader = null;
    this.writer = null;
    this.port = null;
    this.updateSnap({ portState: 'disconnected' });
    this.socket?.closeFromDevice();
  }

  factory = (): SocketLike => {
    const s = new SerialSocket(this);
    this.socket = s;
    if (this.snap.portState === 'connected') {
      setTimeout(() => {
        if (!s.closed) {
          s.openNow();
          this.deliver([this.hello(), this.status()]);
        }
      }, 0);
    }
    return s;
  };

  ingestLine(line: string): void {
    const parsed = parseV04ReadLine(line);
    if (!parsed) return;

    this.updateSnap({
      lastRawLine: parsed.raw,
      liveBt: parsed.bt,
      liveAmbient: parsed.ambient,
      liveFault: parsed.fault ?? null,
      rxCount: this.snap.rxCount + 1,
    });

    if (this.sessionId !== null && this.timeline.state !== 'IDLE' && this.timeline.state !== 'DONE') {
      const elapsed = Math.max(0, Math.round(this.now() - this.sessionStartPerfMs));
      const sample: Sample = {
        v: PROTOCOL_VERSION,
        type: 'sample',
        boot_id: this.bootId,
        session_id: this.sessionId,
        seq: this.nextSeq++,
        elapsed_ms: elapsed,
        bt: parsed.bt,
        et: null,
        xt: null,
        ...(parsed.fault ? { faults: { bt: parsed.fault } } : {}),
      };
      this.storage.push(sample);
      this.deliver([sample]);
    }
  }

  receiveFromClient(raw: string): void {
    let input: unknown;
    try {
      input = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = parseMessage(input);
    if (!parsed.ok) return;
    const m = parsed.message;
    if (m.type === 'command') {
      const prior = this.acks.get(m.request_id);
      if (prior) {
        this.deliver([{ ...prior, replayed: true }]);
        return;
      }
      const res = this.executeCommand(m);
      this.acks.set(m.request_id, res.ack);
      this.deliver([res.ack, ...res.broadcast]);
    } else if (m.type === 'history_request') {
      const records = this.storage.filter((r) => r.seq > m.after_seq);
      this.deliver([
        { v: PROTOCOL_VERSION, type: 'history_chunk', request_id: m.request_id, records },
        {
          v: PROTOCOL_VERSION,
          type: 'history_end',
          request_id: m.request_id,
          last_seq: this.nextSeq > 0 ? this.nextSeq - 1 : null,
          missing: [],
        },
      ]);
    }
  }

  private executeCommand(cmd: Command): { ack: Ack; broadcast: Message[] } {
    const fail = (err: string): { ack: Ack; broadcast: Message[] } => ({
      ack: {
        v: PROTOCOL_VERSION,
        type: 'ack',
        request_id: cmd.request_id,
        ok: false,
        event_seq: null,
        session_id: this.sessionId,
        error: err,
        replayed: false,
      },
      broadcast: [],
    });

    if (cmd.action === 'start_monitor') {
      const r = startMonitor(this.timeline);
      if (!r.ok) return fail(r.reason);
      this.sessionCount++;
      this.sessionId = `${this.bootId}-s${this.sessionCount}`;
      this.sessionStartPerfMs = this.now();
      this.nextSeq = 0;
      this.storage = [];
      this.timeline = r.timeline;
      return {
        ack: {
          v: PROTOCOL_VERSION,
          type: 'ack',
          request_id: cmd.request_id,
          ok: true,
          event_seq: null,
          session_id: this.sessionId,
          error: null,
          replayed: false,
        },
        broadcast: [this.status()],
      };
    }

    if (cmd.session_id !== this.sessionId) return fail('目前無對應批次');

    if (cmd.action === 'reset') {
      if (this.timeline.state !== 'DONE') return fail('僅完成後可重設');
      this.timeline = initialTimeline();
      this.sessionId = null;
      return {
        ack: {
          v: PROTOCOL_VERSION,
          type: 'ack',
          request_id: cmd.request_id,
          ok: true,
          event_seq: null,
          session_id: null,
          error: null,
          replayed: false,
        },
        broadcast: [this.status()],
      };
    }

    const name = EventName.safeParse(cmd.params.event);
    if (!name.success) return fail('未知事件');
    const rawVal = cmd.params.value;
    if (rawVal !== undefined && rawVal !== null && typeof rawVal !== 'number') return fail('數值格式錯誤');
    const val = (rawVal as number | null | undefined) ?? null;
    const elapsed = Math.max(0, Math.round(this.now() - this.sessionStartPerfMs));

    const r = applyEvent(this.timeline, { event: name.data, elapsed_ms: elapsed, value: val });
    if (!r.ok) return fail(r.reason);
    this.timeline = r.timeline;

    const ev: Event = {
      v: PROTOCOL_VERSION,
      type: 'event',
      boot_id: this.bootId,
      session_id: this.sessionId!,
      seq: this.nextSeq++,
      elapsed_ms: elapsed,
      event: name.data,
      value: val,
      source: 'manual',
      request_id: cmd.request_id,
    };
    this.storage.push(ev);
    return {
      ack: {
        v: PROTOCOL_VERSION,
        type: 'ack',
        request_id: cmd.request_id,
        ok: true,
        event_seq: ev.seq,
        session_id: this.sessionId,
        error: null,
        replayed: false,
      },
      broadcast: [ev, this.status()],
    };
  }

  private hello(): Hello {
    return {
      v: PROTOCOL_VERSION,
      type: 'hello',
      boot_id: this.bootId,
      device: { model: 'ESP32 NodeMCU-32S (MAX31855 GPIO27)', firmware: '0.4.0', simulated: false },
      protocol_versions: [PROTOCOL_VERSION],
      channels: ['bt'],
      transports: ['usb'],
      sample_interval_ms: this.pollIntervalMs,
    };
  }

  private status(): Status {
    return {
      v: PROTOCOL_VERSION,
      type: 'status',
      boot_id: this.bootId,
      session_id: this.sessionId,
      state: this.timeline.state,
      last_seq: this.nextSeq > 0 ? this.nextSeq - 1 : null,
      storage: { ok: true, free_bytes: null },
      ...(this.snap.liveFault ? { faults: { bt: this.snap.liveFault } } : {}),
    };
  }

  private startPolling(): void {
    const enc = new TextEncoder();
    const sendRead = () => {
      if (this.writer && this.snap.portState === 'connected') {
        void this.writer.write(enc.encode('READ\n')).catch(() => {
          void this.disconnectPort();
        });
      }
    };
    sendRead();
    this.pollTimer = setInterval(sendRead, this.pollIntervalMs);
  }

  private async readLoop(): Promise<void> {
    if (!this.port?.readable) return;
    const reader = this.port.readable.getReader();
    this.reader = reader;
    const dec = new TextDecoder('utf-8');
    let buf = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          this.ingestLine(line);
        }
      }
    } catch (e) {
      this.updateSnap({ errorText: (e as Error).message || 'USB 序列埠讀取中斷' });
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
      if (this.snap.portState === 'connected') {
        await this.disconnectPort();
      }
    }
  }

  private deliver(msgs: readonly Message[]): void {
    if (!this.socket || this.socket.closed) return;
    for (const m of msgs) this.socket.onmessage?.({ data: JSON.stringify(m) });
  }

  private updateSnap(patch: Partial<SerialSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((fn) => fn());
  }
}

class SerialSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(private readonly ctrl: WebSerialController) {}

  openNow(): void {
    if (!this.closed) this.onopen?.();
  }

  send(data: string): void {
    if (!this.closed) this.ctrl.receiveFromClient(data);
  }

  closeFromDevice(): void {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }

  close(): void {
    this.closed = true;
  }
}
