import { describe, expect, it } from 'vitest';
import { DeviceClient } from '../src/client';
import { parseV04ReadLine, WebSerialController } from '../src/serial';

describe('ESP32 V0.4 READ 回傳解析', () => {
  it('正確解析實機回傳 28.19,-1.00,20.00，取第三欄為 BT 豆溫', () => {
    expect(parseV04ReadLine('28.19,-1.00,20.00\r\n')).toEqual({
      ambient: 28.19,
      bt: 20.0,
      raw: '28.19,-1.00,20.00',
    });
  });

  it('第三欄 <= -1 時判定為斷偶 open，bt 為 null（不轉為 0）', () => {
    expect(parseV04ReadLine('28.19,-1.00,-1.00')).toEqual({
      ambient: 28.19,
      bt: null,
      fault: 'open',
      raw: '28.19,-1.00,-1.00',
    });
  });

  it('第三欄超出合理量測範圍時標記 out_of_range', () => {
    expect(parseV04ReadLine('28.19,-1.00,999.00')).toEqual({
      ambient: 28.19,
      bt: null,
      fault: 'out_of_range',
      raw: '28.19,-1.00,999.00',
    });
  });

  it('忽略空行、註解或欄位不足的行', () => {
    expect(parseV04ReadLine('')).toBeNull();
    expect(parseV04ReadLine('# ready')).toBeNull();
    expect(parseV04ReadLine('28.19,-1.00')).toBeNull();
  });
});

describe('WebSerialController × DeviceClient 整合', () => {
  it('連線後標示為實測硬體（simulated=false），每 500ms 累積 BT 樣本並支援完整狀態機事件', async () => {
    let clock = 1_000;
    const serial = new WebSerialController(() => clock);
    const fakePort = {
      open: async () => undefined,
      close: async () => undefined,
      readable: null,
      writable: null,
    };
    const client = new DeviceClient('serial://usb', serial.factory);
    client.connect();
    const ok = await serial.requestAndConnect(fakePort);
    expect(ok).toBe(true);
    expect(client.link).toBe('open');
    expect(client.hello?.device.simulated).toBe(false);
    expect(client.hello?.channels).toEqual(['bt']);

    // 待機時餵入資料只更新即時預覽，不寫入批次樣本
    serial.ingestLine('28.19,-1.00,20.00');
    expect(serial.snapshot.liveBt).toBe(20);
    expect(client.samples).toHaveLength(0);

    const startAck = await client.command('start_monitor');
    expect(startAck.ok).toBe(true);
    expect(client.status?.state).toBe('PREHEAT');

    for (let i = 0; i < 6; i++) {
      serial.ingestLine(`28.19,-1.00,${(180 + i * 0.5).toFixed(2)}`);
      clock += 500;
    }
    expect(client.samples).toHaveLength(6);
    expect(client.samples[0]?.bt).toBe(180);
    expect(client.samples[5]?.bt).toBe(182.5);

    const chargeAck = await client.command('mark_event', { event: 'CHARGE' });
    expect(chargeAck.ok).toBe(true);
    expect(client.status?.state).toBe('ROASTING');

    await serial.disconnectPort();
    expect(serial.snapshot.portState).toBe('disconnected');
  });
});
