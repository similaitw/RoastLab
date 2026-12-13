import { describe, expect, it } from 'vitest';
import { DeviceClient } from '../src/client';
import { parseV04ReadLine, parseVersionLine, TIMEOUT_WARN_STREAK, WebSerialController } from '../src/serial';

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

/**
 * 依 V0.4 韌體行為模擬的序列埠（只供自動化測試，非實測）：
 * READ → `AT,-1.00,BT`；STOP → `# DEBUG OFF`；UNITS,C → `# OK`；VER → `# RoastLab ESP32 V0.4`。
 */
class MockV04Port {
  bt: number | null = 25;
  at = 28.19;
  silent = false;
  version = 'V0.4';
  /** 把回應切成碎片送出，測試半行處理。 */
  fragment = false;
  writes: string[] = [];
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
  private pending = '';
  private readonly enc = new TextEncoder();

  async open(): Promise<void> {
    this.readable = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.ctrl = c;
      },
    });
    const dec = new TextDecoder();
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        this.pending += dec.decode(chunk);
        let nl: number;
        while ((nl = this.pending.indexOf('\n')) !== -1) {
          const cmd = this.pending.slice(0, nl).trim();
          this.pending = this.pending.slice(nl + 1);
          this.writes.push(cmd);
          this.respond(cmd);
        }
      },
    });
    // 開機訊息與雜訊，應被忽略
    this.emit('ets Jun  8 2016 00:22:57\r\n# boot\r\n');
  }

  async close(): Promise<void> {
    try {
      this.ctrl?.close();
    } catch {
      // already closed
    }
  }

  /** 模擬拔線：讀取端出錯。 */
  unplug(): void {
    this.ctrl?.error(new Error('The device has been lost.'));
  }

  emit(text: string): void {
    if (!this.fragment) {
      this.ctrl?.enqueue(this.enc.encode(text));
      return;
    }
    for (let i = 0; i < text.length; i += 3) this.ctrl?.enqueue(this.enc.encode(text.slice(i, i + 3)));
  }

  private respond(cmd: string): void {
    if (this.silent) return;
    const t = (v: number | null) => (v === null ? '-1.00' : v.toFixed(2));
    if (cmd === 'READ') this.emit(`${t(this.at)},-1.00,${t(this.bt)}\r\n`);
    else if (cmd === 'STOP') this.emit('# DEBUG OFF\r\n');
    else if (cmd === 'UNITS,C') this.emit('# OK\r\n');
    else if (cmd === 'VER') this.emit(`# RoastLab ESP32 ${this.version}\r\n`);
  }
}

const FAST = { settleMs: 50, commandTimeoutMs: 100, readTimeoutMs: 100, pollIntervalMs: 20 };

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('等待條件逾時');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('Web Serial 握手與 READ 輪詢（V0.4 模擬序列埠）', () => {
  it('開埠後依序送 STOP、UNITS,C、VER，確認版本與單位，之後才送 READ', async () => {
    const port = new MockV04Port();
    const serial = new WebSerialController(() => Date.now(), FAST);
    expect(await serial.requestAndConnect(port)).toBe(true);
    await until(() => serial.snapshot.phase === 'polling' && serial.snapshot.liveBt !== null);
    expect(port.writes.slice(0, 4)).toEqual(['STOP', 'UNITS,C', 'VER', 'READ']);
    expect(serial.snapshot.firmwareVersion).toBe('0.4');
    expect(serial.snapshot.firmwareLine).toBe('# RoastLab ESP32 V0.4');
    expect(serial.snapshot.unitsConfirmed).toBe(true);
    expect(serial.snapshot.warnText).toBeNull();
    expect(serial.snapshot.liveBt).toBe(25);
    await serial.disconnectPort();
  });

  it('每筆 READ 等到回應才送下一筆：寫出的 READ 數不超過收到的回應數 + 1', async () => {
    const port = new MockV04Port();
    const serial = new WebSerialController(() => Date.now(), FAST);
    await serial.requestAndConnect(port);
    await until(() => serial.snapshot.rxCount >= 5);
    const reads = port.writes.filter((w) => w === 'READ').length;
    expect(reads).toBeLessThanOrEqual(serial.snapshot.rxCount + 1);
    await serial.disconnectPort();
  });

  it('回應被切成碎片（半行）時仍能正確組回整行', async () => {
    const port = new MockV04Port();
    port.fragment = true;
    port.bt = 123.25;
    const serial = new WebSerialController(() => Date.now(), FAST);
    await serial.requestAndConnect(port);
    await until(() => serial.snapshot.liveBt !== null);
    expect(serial.snapshot.liveBt).toBe(123.25);
    expect(serial.snapshot.firmwareVersion).toBe('0.4');
    await serial.disconnectPort();
  });

  it('裝置不回應：握手給出提醒，READ 逾時記為 null 缺口而不是補值', async () => {
    const port = new MockV04Port();
    const serial = new WebSerialController(() => Date.now(), FAST);
    const client = new DeviceClient('serial://usb', serial.factory);
    client.connect();
    await serial.requestAndConnect(port);
    await until(() => serial.snapshot.phase === 'polling' && serial.snapshot.rxCount >= 2);
    await client.command('start_monitor');
    await until(() => client.samples.some((s) => s.bt === 25));
    port.silent = true;
    await until(() => serial.snapshot.consecutiveTimeouts >= TIMEOUT_WARN_STREAK);
    expect(serial.snapshot.liveBt).toBeNull();
    expect(serial.snapshot.liveFault).toBe('no_response');
    expect(serial.snapshot.warnText).toMatch(/無回應/);
    const gaps = client.samples.filter((s) => s.bt === null);
    expect(gaps.length).toBeGreaterThanOrEqual(TIMEOUT_WARN_STREAK);
    expect(gaps.every((s) => s.faults?.bt === 'no_response')).toBe(true);
    // 恢復回應後清除提醒、連續逾時歸零
    port.silent = false;
    await until(() => serial.snapshot.consecutiveTimeouts === 0 && serial.snapshot.liveBt === 25);
    expect(serial.snapshot.warnText).toBeNull();
    await serial.disconnectPort();
  });

  it('完全不回應指令時提示檢查 COM 埠與占用程式', async () => {
    const port = new MockV04Port();
    port.silent = true;
    const serial = new WebSerialController(() => Date.now(), FAST);
    await serial.requestAndConnect(port);
    await until(() => serial.snapshot.phase === 'polling');
    expect(serial.snapshot.unitsConfirmed).toBe(false);
    expect(serial.snapshot.firmwareVersion).toBeNull();
    expect(serial.snapshot.warnText).toMatch(/Arduino IDE/);
    await serial.disconnectPort();
  });

  it('未知韌體版本給出提醒但仍可使用', async () => {
    const port = new MockV04Port();
    port.version = 'V0.3';
    const serial = new WebSerialController(() => Date.now(), FAST);
    await serial.requestAndConnect(port);
    await until(() => serial.snapshot.phase === 'polling');
    expect(serial.snapshot.firmwareVersion).toBe('0.3');
    expect(serial.snapshot.warnText).toMatch(/V0\.3 未經測試/);
    await serial.disconnectPort();
  });

  it('拔線：自動釋放資源、狀態變為未連線，批次中留下缺口；可再重新連線', async () => {
    const port = new MockV04Port();
    const serial = new WebSerialController(() => Date.now(), FAST);
    const client = new DeviceClient('serial://usb', serial.factory);
    client.connect();
    await serial.requestAndConnect(port);
    await until(() => serial.snapshot.phase === 'polling');
    await client.command('start_monitor');
    await until(() => client.samples.length >= 2);
    port.unplug();
    await until(() => serial.snapshot.portState === 'disconnected');
    expect(serial.snapshot.phase).toBe('idle');
    expect(serial.snapshot.errorText).toMatch(/lost/);

    const port2 = new MockV04Port();
    port2.bt = 30;
    expect(await serial.requestAndConnect(port2)).toBe(true);
    await until(() => serial.snapshot.liveBt === 30);
    expect(port2.writes.slice(0, 3)).toEqual(['STOP', 'UNITS,C', 'VER']);
    await serial.disconnectPort();
  });
});

describe('parseVersionLine', () => {
  it('解析 VER 回應', () => {
    expect(parseVersionLine('# RoastLab ESP32 V0.4')).toBe('0.4');
    expect(parseVersionLine('# RoastLab ESP32 V0.5.1')).toBe('0.5.1');
    expect(parseVersionLine('# OK')).toBeNull();
    expect(parseVersionLine('# DEBUG OFF')).toBeNull();
  });
});
