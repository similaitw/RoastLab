import {
  parseMessage,
  PROTOCOL_VERSION,
  RecordDeduper,
  type Ack,
  type Command,
  type Event,
  type Hello,
  type Message,
  type RecordMessage,
  type Sample,
  type SequenceTracker,
  type Status,
} from '@roastlab/protocol';

/** 與瀏覽器 WebSocket 相容的最小介面，測試時可注入假連線。 */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;
export type LinkState = 'connecting' | 'open' | 'closed';

export interface ClientOptions {
  reconnectMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  newRequestId?: () => string;
}

interface PendingCommand {
  command: Command;
  resolve: (ack: Ack) => void;
}

/**
 * 裝置連線與本地副本。裝置是時間、序號、事件的權威；本端只做去重、排序與補傳。
 * 斷線重連後：以 after_seq 補傳缺漏，並以相同 request_id 重送未確認命令（裝置端冪等）。
 */
export class DeviceClient {
  link: LinkState = 'closed';
  hello: Hello | null = null;
  status: Status | null = null;
  bootId: string | null = null;
  sessionId: string | null = null;
  samples: Sample[] = [];
  events: Event[] = [];
  /** 協定錯誤與通知，最新在後。 */
  notices: string[] = [];
  received = 0;
  duplicates = 0;
  /** 瀏覽器拒絕建立連線（例如 HTTPS 頁面連 ws://）時的原因；重試也不會成功，因此停止重連。 */
  linkError: string | null = null;
  /** 每次狀態變動遞增，供 React useSyncExternalStore 判斷更新。 */
  version = 0;

  private socket: SocketLike | null = null;
  private deduper = new RecordDeduper();
  private historyPending: string | null = null;
  private readonly pending = new Map<string, PendingCommand>();
  private readonly listeners = new Set<() => void>();
  private stopped = true;
  private counter = 0;
  private readonly reconnectMs: number;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly newRequestId: () => string;

  constructor(
    private readonly url: string,
    private readonly factory: SocketFactory,
    options: ClientOptions = {},
  ) {
    this.reconnectMs = options.reconnectMs ?? 2_000;
    this.schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    const prefix = Math.random().toString(36).slice(2, 8);
    this.newRequestId = options.newRequestId ?? (() => `web-${prefix}-${++this.counter}`);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  connect(): void {
    this.stopped = false;
    this.open();
  }

  disconnect(): void {
    this.stopped = true;
    this.socket?.close();
  }

  get tracker(): SequenceTracker | null {
    if (!this.bootId || !this.sessionId) return null;
    return this.deduper.tracker({ boot_id: this.bootId, session_id: this.sessionId });
  }

  get pendingCommands(): number {
    return this.pending.size;
  }

  /** 送出命令；斷線時保留，重連後以同一 request_id 重送，直到收到 ack。 */
  command(action: Command['action'], params: Record<string, unknown> = {}): Promise<Ack> {
    const command: Command = {
      v: PROTOCOL_VERSION,
      type: 'command',
      request_id: this.newRequestId(),
      session_id: action === 'start_monitor' ? null : this.sessionId,
      action,
      params,
    };
    return new Promise((resolve) => {
      this.pending.set(command.request_id, { command, resolve });
      if (this.link === 'open') this.send(command);
      this.emit();
    });
  }

  private open(): void {
    this.link = 'connecting';
    this.emit();
    let socket: SocketLike;
    try {
      socket = this.factory(this.url);
    } catch (e) {
      // 例如 HTTPS 頁面連不加密的 ws://（混合內容）會同步丟出例外；不可讓整個介面當掉
      this.link = 'closed';
      this.linkError = (e as Error).message || String(e);
      this.notice(`無法建立連線：${this.linkError}`);
      this.emit();
      return;
    }
    this.linkError = null;
    this.socket = socket;
    socket.onopen = () => {
      this.link = 'open';
      for (const p of this.pending.values()) this.send(p.command);
      this.emit();
    };
    socket.onmessage = (ev) => this.handleRaw(ev.data);
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.link = 'closed';
      this.historyPending = null;
      this.emit();
      if (!this.stopped) this.schedule(() => !this.stopped && this.open(), this.reconnectMs);
    };
  }

  private send(m: Message): void {
    this.socket?.send(JSON.stringify(m));
  }

  private handleRaw(data: unknown): void {
    let value: unknown;
    try {
      value = JSON.parse(String(data));
    } catch {
      this.notice('收到無法解析的資料');
      return;
    }
    const parsed = parseMessage(value);
    if (!parsed.ok) {
      this.notice(`協定錯誤（${parsed.code}）：${parsed.detail}`);
      return;
    }
    this.handle(parsed.message);
    this.emit();
  }

  private handle(m: Message): void {
    switch (m.type) {
      case 'hello':
        if (!m.protocol_versions.includes(PROTOCOL_VERSION)) this.notice(`裝置不支援協定 v${PROTOCOL_VERSION}`);
        this.hello = m;
        return;
      case 'status':
        this.status = m;
        this.follow(m.boot_id, m.session_id);
        this.maybeBackfill(m.last_seq);
        return;
      case 'sample':
      case 'event':
        this.record(m);
        return;
      case 'ack': {
        const p = this.pending.get(m.request_id);
        if (!p) return;
        this.pending.delete(m.request_id);
        if (!m.ok) this.notice(`命令未執行：${m.error ?? '未知原因'}`);
        p.resolve(m);
        return;
      }
      case 'history_chunk':
        m.records.forEach((r) => this.record(r));
        return;
      case 'history_end':
        if (m.request_id !== this.historyPending) return;
        this.historyPending = null;
        if (m.missing.length > 0) {
          this.tracker?.markLost(m.missing);
          this.notice(`裝置端也遺失序號 ${m.missing.map(([a, b]) => (a === b ? a : `${a}–${b}`)).join('、')}`);
        }
        return;
      case 'error':
        this.notice(`裝置錯誤（${m.code}）：${m.message}`);
        if (m.request_id && m.request_id === this.historyPending) this.historyPending = null;
        return;
      case 'command':
      case 'history_request':
        return;
    }
  }

  /** 切換到裝置目前的批次；批次改變時清空本地副本。 */
  private follow(bootId: string, sessionId: string | null): void {
    if (sessionId === null) {
      if (this.status?.state === 'IDLE' && this.sessionId !== null) this.reset(bootId, null);
      return;
    }
    if (bootId !== this.bootId || sessionId !== this.sessionId) this.reset(bootId, sessionId);
  }

  private reset(bootId: string, sessionId: string | null): void {
    this.bootId = bootId;
    this.sessionId = sessionId;
    this.samples = [];
    this.events = [];
    this.deduper = new RecordDeduper();
    this.historyPending = null;
  }

  private record(r: RecordMessage): void {
    this.received++;
    if (this.sessionId === null) this.reset(r.boot_id, r.session_id);
    if (r.boot_id !== this.bootId || r.session_id !== this.sessionId) return;
    if (!this.deduper.accept(r)) {
      this.duplicates++;
      return;
    }
    if (r.type === 'sample') insertSorted(this.samples, r);
    else insertSorted(this.events, r);
    if ((this.tracker?.gaps().length ?? 0) > 0) this.maybeBackfill(null);
  }

  private maybeBackfill(deviceLastSeq: number | null): void {
    const t = this.tracker;
    if (!t || this.historyPending || this.link !== 'open') return;
    const behind = deviceLastSeq !== null && deviceLastSeq > t.lastSeen;
    if (!behind && t.gaps().length === 0) return;
    this.historyPending = this.newRequestId();
    this.send({
      v: PROTOCOL_VERSION,
      type: 'history_request',
      request_id: this.historyPending,
      boot_id: this.bootId!,
      session_id: this.sessionId!,
      after_seq: t.afterSeq,
    });
  }

  private notice(text: string): void {
    this.notices = [...this.notices.slice(-19), text];
  }

  private emit(): void {
    this.version++;
    this.listeners.forEach((l) => l());
  }
}

/** 依 elapsed_ms、seq 插入；即時資料多半直接附加在尾端。 */
function insertSorted<T extends RecordMessage>(list: T[], item: T): void {
  let i = list.length;
  while (i > 0) {
    const prev = list[i - 1]!;
    if (prev.elapsed_ms < item.elapsed_ms || (prev.elapsed_ms === item.elapsed_ms && prev.seq < item.seq)) break;
    i--;
  }
  list.splice(i, 0, item);
}
