import { PROTOCOL_VERSION, type Command, type EventName, type Message } from '@roastlab/protocol';
import { suggestTurningPoint, type TimedValue } from '@roastlab/roast-engine';
import type { VirtualDevice } from './device';

export interface DemoOptions {
  /** 開始監測後幾毫秒入豆 */
  chargeAtMs: number;
  dryEndBt: number;
  fcStartBt: number;
  dropBt: number;
  coolMs: number;
  chargePower: number;
  fcPower: number;
}

export const DEFAULT_DEMO: DemoOptions = {
  chargeAtMs: 60_000,
  dryEndBt: 150,
  fcStartBt: 196,
  dropBt: 205,
  coolMs: 240_000,
  chargePower: 85,
  fcPower: 70,
};

/**
 * 示範操作員：只看收到的樣本 BT（如同真人看螢幕）並透過命令標記事件，
 * 用於產生完整模擬批次。所有輸出仍屬模擬資料。
 */
export class DemoOperator {
  private readonly bt: TimedValue[] = [];
  private counter = 0;
  private dropAt: number | null = null;
  private readonly marked = new Set<EventName>();

  constructor(
    private readonly device: VirtualDevice,
    private readonly options: DemoOptions = DEFAULT_DEMO,
  ) {}

  /** 觀察裝置輸出，必要時送出命令；回傳裝置因命令而廣播的訊息。 */
  observe(messages: readonly Message[]): Message[] {
    for (const m of messages) if (m.type === 'sample') this.bt.push({ t_ms: m.elapsed_ms, value: m.bt });
    const out: Message[] = [];
    const send = (event: EventName, value: number | null = null, source: 'manual' | 'auto' = 'manual') => {
      this.marked.add(event);
      out.push(...this.command('mark_event', { event, value, source }));
    };

    if (this.device.state === 'IDLE' && this.device.currentSessionId === null && this.counter === 0) {
      out.push(...this.command('start_monitor', {}));
      return out;
    }

    const t = this.device.elapsedMs;
    const last = this.bt.at(-1)?.value ?? null;
    const o = this.options;
    const state = this.device.state;

    if (state === 'PREHEAT' && t >= o.chargeAtMs) {
      send('CHARGE');
      send('POWER', o.chargePower);
    } else if (state === 'ROASTING') {
      const charge = o.chargeAtMs;
      if (!this.marked.has('TP')) {
        // 於確認回升當下標記（晚於實際最低點數秒），標為 auto；精確時間可於衍生版本修正
        if (suggestTurningPoint(this.bt, charge)) send('TP', null, 'auto');
      } else if (!this.marked.has('DRY_END') && last !== null && last >= o.dryEndBt) {
        send('DRY_END');
      } else if (!this.marked.has('FC_START') && last !== null && last >= o.fcStartBt) {
        send('FC_START');
        send('POWER', o.fcPower);
      } else if (last !== null && last >= o.dropBt) {
        send('DROP');
        this.dropAt = t;
      }
    } else if (state === 'COOLING' && this.dropAt !== null && t >= this.dropAt + o.coolMs) {
      send('COOL_END');
    }
    return out;
  }

  private command(action: Command['action'], params: Record<string, unknown>): Message[] {
    const cmd: Command = {
      v: PROTOCOL_VERSION,
      type: 'command',
      request_id: `demo-${++this.counter}`,
      session_id: this.device.currentSessionId,
      action,
      params,
    };
    const r = this.device.receive(cmd);
    return [...r.replies, ...r.broadcast];
  }
}

/** 以固定步長跑完整示範批次（至 DONE 或逾時），回傳全部輸出。 */
export function runDemo(device: VirtualDevice, options?: DemoOptions, stepMs = 500, maxMs = 30 * 60_000): Message[] {
  const op = new DemoOperator(device, options);
  const all: Message[] = [device.hello(), ...op.observe([])];
  for (let t = 0; t < maxMs && device.state !== 'DONE'; t += stepMs) {
    const live = device.advance(stepMs);
    all.push(...live, ...op.observe(live));
  }
  return all;
}
