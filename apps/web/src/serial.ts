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
import { isAndroid, isWebUsbSupported, requestUsbSerialPort } from './usbSerial';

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
  /** 非致命提醒（版本不符、單位未確認、連續逾時）。 */
  warnText: string | null;
  rxCount: number;
  /** settling＝等 ESP32 開埠重啟；handshaking＝送 STOP/UNITS,C/VER；polling＝READ 輪詢中。 */
  phase: 'idle' | 'settling' | 'handshaking' | 'polling';
  /** VER 回應的原始字串，例如 `# RoastLab ESP32 V0.4`；未回應為 null。 */
  firmwareLine: string | null;
  /** 解析出的版本號，例如 `0.4`。 */
  firmwareVersion: string | null;
  /** UNITS,C 是否收到 `# OK`。 */
  unitsConfirmed: boolean;
  /** 目前連續 READ 逾時次數。 */
  consecutiveTimeouts: number;
  /** 本次連線累計 READ 逾時次數。 */
  totalTimeouts: number;
}

export interface WebSerialOptions {
  /** 開埠後等待 ESP32 重啟穩定的時間，預設 1500ms。 */
  settleMs?: number;
  /** STOP / UNITS,C / VER 每個指令等待回應的上限，預設 1000ms。 */
  commandTimeoutMs?: number;
  /** READ 等待回應的上限，預設 1000ms；逾時記為缺值（null），不補值。 */
  readTimeoutMs?: number;
  /** READ 目標間隔，預設 500ms；實際以收到回應的主機時間記錄。 */
  pollIntervalMs?: number;
}

/** 已知可用的韌體版本（V0.4 起的 READ 三欄格式）。 */
export const SUPPORTED_FIRMWARE = /^0\.(?:[4-9]|\d{2,})/;

/** 解析 VER 回應，例如 `# RoastLab ESP32 V0.4` → `0.4`。 */
export function parseVersionLine(line: string): string | null {
  const m = /^#\s*RoastLab\b.*?\bV(\d+\.\d+(?:\.\d+)?)/i.exec(line.trim());
  return m ? m[1]! : null;
}

/** 連續逾時達此次數時提示裝置可能無回應。 */
export const TIMEOUT_WARN_STREAK = 4;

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

/** 可以連 ESP32：電腦版用 Web Serial，Android 手機版 Chrome 改用 WebUSB 驅動 CH340。 */
export function isUsbConnectSupported(): boolean {
  return isWebSerialSupported() || isWebUsbSupported();
}

/**
 * 目前會用哪種方式連 USB：電腦版 Web Serial，或手機版 WebUSB。
 * Android 版 Chrome 雖然也有 navigator.serial，但它的清單多半只列藍牙裝置、找不到 OTG 接的晶片，
 * 所以 Android 只要有 WebUSB 就優先用 WebUSB。
 */
export function usbConnectMode(): 'web-serial' | 'webusb' | 'none' {
  if (isAndroid() && isWebUsbSupported()) return 'webusb';
  if (isWebSerialSupported()) return 'web-serial';
  if (isWebUsbSupported()) return 'webusb';
  return 'none';
}

/**
 * Web Serial 直接連線控制器（保留 ESP32 V0.4 韌體，免重燒）：
 * - USB 115200 baud 8N1；開埠後等 ESP32 重啟，送 STOP、UNITS,C、VER 確認單位與版本
 * - 之後送 `READ\n`，等到回應或逾時才送下一筆（目標間隔 500ms）；逾時記為 null 缺口
 * - 解析第三欄 BT 豆溫，轉發為標準 @roastlab/protocol 訊息供 DeviceClient、uPlot 與 IndexedDB 使用
 * - V0.4 無序號／時戳／補傳：session、seq、事件都由瀏覽器端建立，斷線會留下明確缺口
 */
export class WebSerialController {
  readonly baudRate = 115200;
  readonly pollIntervalMs: number;
  readonly settleMs: number;
  readonly commandTimeoutMs: number;
  readonly readTimeoutMs: number;

  private snap: SerialSnapshot = {
    portState: 'disconnected',
    lastRawLine: null,
    liveBt: null,
    liveAmbient: null,
    liveFault: null,
    errorText: null,
    warnText: null,
    rxCount: 0,
    phase: 'idle',
    firmwareLine: null,
    firmwareVersion: null,
    unitsConfirmed: false,
    consecutiveTimeouts: 0,
    totalTimeouts: 0,
  };

  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  /** 每次連線遞增；舊的握手／輪詢迴圈看到不同值就結束。 */
  private runToken = 0;
  private controlWaiter: { match: (line: string) => boolean; resolve: (line: string | null) => void } | null = null;
  private readWaiter: ((line: string | null) => void) | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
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

  constructor(now: () => number = () => performance.now(), options: WebSerialOptions = {}) {
    this.now = now;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.settleMs = options.settleMs ?? 1500;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 1000;
    this.readTimeoutMs = options.readTimeoutMs ?? 1000;
  }

  get snapshot(): SerialSnapshot {
    return this.snap;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * 跳出裝置選單並連線。
   * allUsb：手機上找不到裝置時，改列出所有 USB 裝置（不篩晶片），方便查出晶片型號。
   */
  async requestAndConnect(customPort?: SerialPortLike, options: { allUsb?: boolean } = {}): Promise<boolean> {
    if (this.snap.portState === 'connecting' || this.snap.portState === 'connected') return true;
    this.updateSnap({ portState: 'connecting', errorText: null });

    try {
      const nav = (typeof navigator !== 'undefined' ? navigator : {}) as unknown as WebSerialNavigator;
      let port: SerialPortLike;
      const mode = usbConnectMode();
      if (customPort) port = customPort;
      // Android：一律走 WebUSB 直接驅動 ESP32 板上的 USB 晶片（CH340、CP2102、CH9102 等）
      else if (options.allUsb || mode === 'webusb') port = await requestUsbSerialPort(Boolean(options.allUsb));
      else if (nav.serial) port = await nav.serial.requestPort();
      else throw new Error('此瀏覽器不能連 USB，請改用電腦版 Chrome／Edge，或 Android 手機的 Chrome');
      await port.open({ baudRate: this.baudRate });
      this.port = port;
      this.writer = port.writable ? port.writable.getWriter() : null;
      this.updateSnap({
        portState: 'connected',
        errorText: null,
        warnText: null,
        phase: 'settling',
        firmwareLine: null,
        firmwareVersion: null,
        unitsConfirmed: false,
        consecutiveTimeouts: 0,
        totalTimeouts: 0,
      });

      this.socket?.openNow();
      this.deliver([this.hello(), this.status()]);
      const token = ++this.runToken;
      void this.readLoop();
      void this.runSession(token);
      return true;
    } catch (e) {
      const msg = (e as Error).message || String(e);
      // 使用者取消選擇連接埠時不顯示紅字錯誤
      const cancelled = /No port selected|No device selected|cancelled|aborted/i.test(msg);
      this.updateSnap({ portState: 'disconnected', errorText: cancelled ? null : msg });
      return false;
    }
  }

  async disconnectPort(): Promise<void> {
    const wasConnected = this.snap.portState !== 'disconnected';
    this.runToken++;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.controlWaiter?.resolve(null);
    this.controlWaiter = null;
    this.readWaiter?.(null);
    this.readWaiter = null;
    // 批次進行中斷線：留下一筆 null 樣本作為明確缺口（V0.4 無法補傳）
    if (wasConnected) this.recordGap('no_response');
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
    this.updateSnap({ portState: 'disconnected', phase: 'idle' });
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

  /** 處理序列埠收到的一整行：`#` 開頭為控制回應／開機訊息，其餘當作 READ 回應。 */
  handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('#')) {
      const w = this.controlWaiter;
      if (w && w.match(trimmed)) {
        this.controlWaiter = null;
        w.resolve(trimmed);
      }
      return;
    }
    const w = this.readWaiter;
    this.readWaiter = null;
    // 沒有等待中的 READ（例如逾時後才到的晚到回應）時丟棄，避免一筆回應對到兩個請求
    if (!w) return;
    this.ingestLine(trimmed);
    w(trimmed);
  }

  ingestLine(line: string): void {
    const parsed = parseV04ReadLine(line);
    if (!parsed) return;
    if (this.snap.consecutiveTimeouts > 0 && this.snap.warnText?.startsWith('READ')) {
      this.updateSnap({ warnText: null });
    }
    this.updateSnap({ consecutiveTimeouts: 0 });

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

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.timers.delete(t);
        resolve();
      }, ms);
      this.timers.add(t);
    });
  }

  private async write(text: string): Promise<boolean> {
    if (!this.writer) return false;
    try {
      await this.writer.write(new TextEncoder().encode(text));
      return true;
    } catch {
      void this.disconnectPort();
      return false;
    }
  }

  /** 送出控制指令並等待符合條件的 `#` 回應；逾時回傳 null。 */
  private async command(cmd: string, match: (line: string) => boolean): Promise<string | null> {
    const reply = new Promise<string | null>((resolve) => {
      this.controlWaiter = { match, resolve };
    });
    const timeout = this.sleep(this.commandTimeoutMs).then(() => null);
    await this.write(`${cmd}\n`);
    const r = await Promise.race([reply, timeout]);
    if (r === null) this.controlWaiter = null;
    return r;
  }

  private async runSession(token: number): Promise<void> {
    const alive = () => token === this.runToken && this.snap.portState === 'connected';
    // 開埠時 CH340 的 DTR/RTS 會讓 ESP32 重新開機，先等它穩定；期間的開機訊息直接忽略
    await this.sleep(this.settleMs);
    if (!alive()) return;
    this.updateSnap({ phase: 'handshaking' });

    const warns: string[] = [];
    const stop = await this.command('STOP', (l) => /DEBUG OFF/i.test(l));
    if (!alive()) return;
    const units = await this.command('UNITS,C', (l) => /^#\s*OK\b/i.test(l));
    if (!alive()) return;
    const ver = await this.command('VER', (l) => parseVersionLine(l) !== null);
    if (!alive()) return;

    const version = ver ? parseVersionLine(ver) : null;
    if (!units) warns.push('未確認攝氏單位（UNITS,C 無 # OK 回應）');
    if (!ver) warns.push('韌體未回應版本（VER），請確認是 RoastLab ESP32 韌體');
    else if (version && !SUPPORTED_FIRMWARE.test(version)) warns.push(`韌體版本 V${version} 未經測試，READ 格式可能不同`);
    if (!stop && !units && !ver) warns.push('裝置對指令都沒有回應，請確認選對 COM 埠、已關閉 Arduino IDE 序列埠監控與 Artisan');

    this.updateSnap({
      phase: 'polling',
      firmwareLine: ver,
      firmwareVersion: version,
      unitsConfirmed: units !== null,
      warnText: warns.length ? warns.join('；') : null,
    });

    while (alive()) {
      const t0 = this.now();
      const reply = new Promise<string | null>((resolve) => {
        this.readWaiter = resolve;
      });
      const timeout = this.sleep(this.readTimeoutMs).then(() => null);
      if (!(await this.write('READ\n'))) return;
      const line = await Promise.race([reply, timeout]);
      if (!alive()) return;
      if (line === null) {
        this.readWaiter = null;
        this.onReadTimeout();
      }
      const wait = this.pollIntervalMs - (this.now() - t0);
      if (wait > 0) await this.sleep(wait);
    }
  }

  private onReadTimeout(): void {
    const streak = this.snap.consecutiveTimeouts + 1;
    this.updateSnap({
      consecutiveTimeouts: streak,
      totalTimeouts: this.snap.totalTimeouts + 1,
      liveBt: null,
      liveFault: 'no_response',
      ...(streak >= TIMEOUT_WARN_STREAK ? { warnText: `READ 連續 ${streak} 次無回應，請檢查 USB 線與裝置` } : {}),
    });
    this.recordGap('no_response');
  }

  /** 批次進行中記一筆 null 樣本（缺口），不補值、不沿用上一筆。 */
  private recordGap(fault: SensorFault): void {
    if (this.sessionId === null || this.timeline.state === 'IDLE' || this.timeline.state === 'DONE') return;
    const sample: Sample = {
      v: PROTOCOL_VERSION,
      type: 'sample',
      boot_id: this.bootId,
      session_id: this.sessionId,
      seq: this.nextSeq++,
      elapsed_ms: Math.max(0, Math.round(this.now() - this.sessionStartPerfMs)),
      bt: null,
      et: null,
      xt: null,
      faults: { bt: fault },
    };
    this.storage.push(sample);
    this.deliver([sample]);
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
          this.handleLine(line);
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
