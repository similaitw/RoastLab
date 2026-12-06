import { describe, expect, it } from 'vitest';
import type { Message } from '@roastlab/protocol';
import { VirtualDevice, type DeviceOptions } from '@roastlab/simulator';
import { DeviceClient, type SocketLike } from '../src/client';

/** 以記憶體模擬 WebSocket，將客戶端直接接到虛擬裝置。 */
class FakeNetwork {
  readonly device: VirtualDevice;
  readonly sockets: FakeSocket[] = [];
  /** 裝置處理命令後不回覆（模擬 ack 在途中遺失）。 */
  dropReplies = false;
  private reconnects: (() => void)[] = [];

  constructor(options: DeviceOptions = {}) {
    this.device = new VirtualDevice(options);
  }

  client(): DeviceClient {
    return new DeviceClient('ws://fake', () => this.newSocket(), {
      schedule: (fn) => this.reconnects.push(fn),
    });
  }

  /** 讓所有待連線 socket 完成連線，並送出 hello 與 status。 */
  accept(): void {
    for (const s of this.sockets) {
      if (s.state !== 'pending') continue;
      s.state = 'open';
      s.onopen?.();
      s.deliver(this.device.hello());
      s.deliver(this.device.status());
    }
  }

  advance(ms: number): void {
    this.broadcast(this.device.advance(ms));
  }

  drop(): void {
    for (const s of this.sockets) if (s.state === 'open') s.close();
  }

  reconnect(): void {
    const pending = this.reconnects;
    this.reconnects = [];
    pending.forEach((fn) => fn());
    this.accept();
  }

  broadcast(messages: readonly Message[]): void {
    for (const s of this.sockets) if (s.state === 'open') messages.forEach((m) => s.deliver(m));
  }

  private newSocket(): SocketLike {
    const s = new FakeSocket(this);
    this.sockets.push(s);
    return s;
  }
}

class FakeSocket implements SocketLike {
  state: 'pending' | 'open' | 'closed' = 'pending';
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(private readonly net: FakeNetwork) {}

  send(data: string): void {
    if (this.state !== 'open') throw new Error('socket 未連線');
    const r = this.net.device.receive(JSON.parse(data));
    if (!this.net.dropReplies) r.replies.forEach((m) => this.deliver(m));
    this.net.broadcast(r.broadcast);
  }

  deliver(m: Message): void {
    if (this.state === 'open') this.onmessage?.({ data: JSON.stringify(m) });
  }

  close(): void {
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.onclose?.();
  }
}

async function startedPair(options: DeviceOptions = {}) {
  const net = new FakeNetwork(options);
  const client = net.client();
  client.connect();
  net.accept();
  const ack = await client.command('start_monitor');
  expect(ack.ok).toBe(true);
  return { net, client };
}

const expectedSamples = (ms: number) => Math.floor(ms / 500);

describe('DeviceClient × VirtualDevice', () => {
  it('開始監測後接收樣本，並辨識模擬資料', async () => {
    const { net, client } = await startedPair();
    net.advance(10_000);
    expect(client.hello?.device.simulated).toBe(true);
    expect(client.samples).toHaveLength(expectedSamples(10_000));
    expect(client.status?.state).toBe('PREHEAT');
  });

  it('斷線期間的資料在重連後自動補傳，無缺口', async () => {
    const { net, client } = await startedPair();
    net.advance(5_000);
    net.drop();
    expect(client.link).toBe('closed');
    net.advance(10_000); // 斷線中，即時資料遺失
    net.reconnect();
    expect(client.link).toBe('open');
    net.advance(5_000);
    expect(client.samples).toHaveLength(expectedSamples(20_000));
    expect(client.tracker?.gaps()).toEqual([]);
    const seqs = client.samples.map((s) => s.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('ack 遺失時以同一 request_id 重送，裝置不重複執行', async () => {
    const { net, client } = await startedPair();
    net.advance(2_000);
    net.dropReplies = true;
    const charge = client.command('mark_event', { event: 'CHARGE' });
    expect(client.pendingCommands).toBe(1);
    net.drop();
    net.dropReplies = false;
    net.reconnect();
    const ack = await charge;
    expect(ack).toMatchObject({ ok: true, replayed: true });
    net.advance(1_000);
    expect(client.events.filter((e) => e.event === 'CHARGE')).toHaveLength(1);
    expect(client.pendingCommands).toBe(0);
  });

  it('斷線時下的命令在重連後送出', async () => {
    const { net, client } = await startedPair();
    net.advance(1_000);
    net.drop();
    const p = client.command('mark_event', { event: 'CHARGE' });
    net.reconnect();
    expect((await p).ok).toBe(true);
    expect(client.status?.state).toBe('ROASTING');
  });

  it('重複與亂序：本地資料不重複且依時間排序', async () => {
    const { net, client } = await startedPair({
      faults: [
        { kind: 'duplicate', from_ms: 1_000, to_ms: 3_000 },
        { kind: 'reorder', from_ms: 3_000, to_ms: 5_000 },
      ],
    });
    net.advance(8_000);
    expect(client.duplicates).toBeGreaterThan(0);
    const t = client.samples.map((s) => s.elapsed_ms);
    expect(t).toEqual(t.map((_, i) => i * 500));
  });

  it('裝置 SD 也遺失的區間標記為確認遺失並通知', async () => {
    const { net, client } = await startedPair({
      faults: [
        { kind: 'storage_failure', from_ms: 2_000, to_ms: 3_000 },
        { kind: 'transport_drop', from_ms: 2_000, to_ms: 3_000 },
      ],
    });
    net.advance(6_000);
    expect(client.tracker?.lostRanges()).toEqual([[4, 5]]);
    expect(client.tracker?.gaps()).toEqual([]);
    expect(client.notices.at(-1)).toContain('遺失');
  });

  it('新批次開始時清空舊資料', async () => {
    const { net, client } = await startedPair();
    net.advance(2_000);
    for (const event of ['CHARGE', 'DROP', 'COOL_END']) {
      await client.command('mark_event', { event });
      net.advance(1_000);
    }
    await client.command('reset');
    expect(client.status?.state).toBe('IDLE');
    await client.command('start_monitor');
    net.advance(2_000);
    expect(client.events).toHaveLength(0);
    expect(client.samples[0]?.seq).toBe(0);
    expect(client.sessionId).toBe(net.device.currentSessionId);
  });
});

describe('DeviceClient 連線被瀏覽器拒絕', () => {
  it('建立 WebSocket 時丟出例外（混合內容）不會拋出，並記錄原因、停止重連', () => {
    let attempts = 0;
    const scheduled: (() => void)[] = [];
    const client = new DeviceClient(
      'ws://example/ws',
      () => {
        attempts++;
        throw new Error('An insecure WebSocket connection may not be initiated from a page loaded over HTTPS.');
      },
      { schedule: (fn) => scheduled.push(fn) },
    );
    expect(() => client.connect()).not.toThrow();
    expect(client.link).toBe('closed');
    expect(client.linkError).toContain('insecure WebSocket');
    expect(client.notices.at(-1)).toContain('無法建立連線');
    expect(scheduled).toHaveLength(0);
    expect(attempts).toBe(1);
  });
});
