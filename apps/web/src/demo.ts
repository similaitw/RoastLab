import type { Message } from '@roastlab/protocol';
import { DemoOperator, VirtualDevice } from '@roastlab/simulator';
import type { SocketLike } from './client';

/**
 * 展示模式：在瀏覽器內執行虛擬裝置，透過與 WebSocket 相同的介面接到 DeviceClient。
 * 用於 Vercel 等沒有實體裝置的 HTTPS 網址；所有資料皆為模擬（hello.device.simulated = true），非實測。
 */

export interface DemoOptions {
  /** 時間倍率，1 為真實時間。 */
  speed: number;
  /** true：由示範操作員自動按事件；false：由使用者自己操作。 */
  auto: boolean;
}

const TICK_MS = 100;

export class DemoController {
  options: DemoOptions;
  private device = new VirtualDevice({ seed: Date.now() % 100_000 });
  private operator: DemoOperator | null = null;
  private socket: DemoSocket | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(options: Partial<DemoOptions> = {}) {
    this.options = { speed: 10, auto: false, ...options };
    if (this.options.auto) this.operator = new DemoOperator(this.device);
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setSpeed(speed: number): void {
    this.options = { ...this.options, speed };
    this.emit();
  }

  setAuto(auto: boolean): void {
    this.options = { ...this.options, auto };
    this.operator = auto ? new DemoOperator(this.device) : null;
    if (auto) this.deliver(this.operator!.observe([]));
    this.emit();
  }

  /** 重新開始：換一台新的虛擬裝置（新的 boot_id），網頁會清空並跟隨新批次。 */
  restart(): void {
    this.device = new VirtualDevice({ seed: Date.now() % 100_000, bootId: `sim-boot-${Date.now().toString(36)}` });
    this.operator = this.options.auto ? new DemoOperator(this.device) : null;
    this.deliver([this.device.hello(), this.device.status()]);
    if (this.operator) this.deliver(this.operator.observe([]));
    this.emit();
  }

  /** 供 DeviceClient 使用的連線工廠。 */
  factory = (): SocketLike => {
    const s = new DemoSocket(this);
    this.socket = s;
    // 非同步開啟，與真實 WebSocket 行為一致
    setTimeout(() => {
      if (s.closed) return;
      s.onopen?.();
      this.deliver([this.device.hello(), this.device.status()]);
      if (this.operator) this.deliver(this.operator.observe([]));
      this.start();
    }, 0);
    return s;
  };

  /** 客戶端送來的訊息（命令、補傳請求）。 */
  receive(data: string): void {
    let input: unknown;
    try {
      input = JSON.parse(data);
    } catch {
      input = data;
    }
    const r = this.device.receive(input);
    this.deliver(r.replies);
    this.deliver(r.broadcast);
  }

  close(s: DemoSocket): void {
    if (this.socket === s) {
      this.socket = null;
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
    }
  }

  private start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const live = this.device.advance(TICK_MS * this.options.speed);
      this.deliver(live);
      if (this.operator) this.deliver(this.operator.observe(live));
    }, TICK_MS);
  }

  private deliver(messages: readonly Message[]): void {
    const s = this.socket;
    if (!s || s.closed) return;
    for (const m of messages) s.onmessage?.({ data: JSON.stringify(m) });
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }
}

class DemoSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(private readonly controller: DemoController) {}

  send(data: string): void {
    if (!this.closed) this.controller.receive(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.controller.close(this);
    this.onclose?.();
  }
}
