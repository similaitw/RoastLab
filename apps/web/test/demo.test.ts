import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceClient } from '../src/client';
import { DemoController } from '../src/demo';

describe('展示模式', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('瀏覽器內模擬器經 DeviceClient 連線，資料標示為模擬並可下命令', async () => {
    const demo = new DemoController({ speed: 10 });
    const client = new DeviceClient('demo://local', demo.factory);
    client.connect();
    await vi.advanceTimersByTimeAsync(10);
    expect(client.link).toBe('open');
    expect(client.hello?.device.simulated).toBe(true);

    const ack = client.command('start_monitor');
    await vi.advanceTimersByTimeAsync(10);
    expect((await ack).ok).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000); // 10 倍速 ≈ 20 秒模擬時間
    expect(client.status?.state).toBe('PREHEAT');
    expect(client.samples.length).toBeGreaterThan(20);
    client.disconnect();
  });

  it('自動操作會自行開始監測；重新開始換新批次', async () => {
    const demo = new DemoController({ speed: 20, auto: true });
    const client = new DeviceClient('demo://local', demo.factory);
    client.connect();
    await vi.advanceTimersByTimeAsync(4_000); // 80 秒模擬時間，已過入豆
    expect(client.events.some((e) => e.event === 'CHARGE')).toBe(true);
    const oldBoot = client.bootId;
    demo.restart();
    await vi.advanceTimersByTimeAsync(500);
    expect(client.bootId).not.toBe(oldBoot);
    client.disconnect();
  });
});
