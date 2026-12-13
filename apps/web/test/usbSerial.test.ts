import { describe, expect, it } from 'vitest';
import { WebSerialController } from '../src/serial';
import { CH34X_FILTERS, Ch34xUsbPort, ch34xBaudRegisters, type UsbDeviceLike } from '../src/usbSerial';

type Setup = { requestType: 'vendor'; recipient: 'device'; request: number; value: number; index: number };

/** 模擬接在 WebUSB 上的 CH340 + ESP32 V0.4 韌體（非實機）。 */
class MockCh340Device implements UsbDeviceLike {
  vendorId = 0x1a86;
  productId = 0x7523;
  opened = false;
  claimed = false;
  configuration: UsbDeviceLike['configuration'] = null;
  controls: Array<{ dir: 'in' | 'out'; request: number; value: number; index: number }> = [];
  writes: string[] = [];
  bt = 25;
  silentControl = false;
  unplugged = false;
  private rx: Uint8Array[] = [];
  private waiters: Array<() => void> = [];
  private pending = '';
  private readonly enc = new TextEncoder();
  private readonly dec = new TextDecoder();

  async open(): Promise<void> {
    this.opened = true;
  }
  async close(): Promise<void> {
    this.opened = false;
    this.wake();
  }
  async selectConfiguration(): Promise<void> {
    this.configuration = {
      configurationValue: 1,
      interfaces: [
        {
          interfaceNumber: 0,
          alternate: {
            endpoints: [
              { endpointNumber: 2, direction: 'in', type: 'bulk', packetSize: 32 },
              { endpointNumber: 2, direction: 'out', type: 'bulk', packetSize: 32 },
              { endpointNumber: 1, direction: 'in', type: 'interrupt', packetSize: 8 },
            ],
          },
        },
      ],
    };
  }
  async claimInterface(): Promise<void> {
    this.claimed = true;
  }
  async releaseInterface(): Promise<void> {
    this.claimed = false;
  }
  async controlTransferOut(setup: Setup): Promise<{ status: string }> {
    this.controls.push({ dir: 'out', request: setup.request, value: setup.value, index: setup.index });
    return { status: 'ok' };
  }
  async controlTransferIn(setup: Setup, length: number): Promise<{ status: string; data?: DataView }> {
    this.controls.push({ dir: 'in', request: setup.request, value: setup.value, index: setup.index });
    return { status: 'ok', data: new DataView(new Uint8Array(length).buffer) };
  }
  async transferIn(_ep: number, length: number): Promise<{ status: string; data?: DataView }> {
    while (this.rx.length === 0) {
      if (this.unplugged) throw new Error('The device was disconnected.');
      if (!this.opened) throw new Error('The device must be opened first.');
      await new Promise<void>((r) => this.waiters.push(r));
    }
    let chunk = this.rx.shift()!;
    if (chunk.length > length) {
      this.rx.unshift(chunk.slice(length));
      chunk = chunk.slice(0, length);
    }
    return { status: 'ok', data: new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength) };
  }
  async transferOut(_ep: number, data: BufferSource): Promise<{ status: string }> {
    if (this.unplugged) throw new Error('The device was disconnected.');
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
    this.pending += this.dec.decode(bytes);
    let nl: number;
    while ((nl = this.pending.indexOf('\n')) !== -1) {
      const cmd = this.pending.slice(0, nl).trim();
      this.pending = this.pending.slice(nl + 1);
      this.writes.push(cmd);
      if (cmd === 'READ') this.emit(`28.19,-1.00,${this.bt.toFixed(2)}\r\n`);
      else if (cmd === 'STOP') this.emit('# DEBUG OFF\r\n');
      else if (cmd === 'UNITS,C') this.emit('# OK\r\n');
      else if (cmd === 'VER') this.emit('# RoastLab ESP32 V0.4\r\n');
    }
    return { status: 'ok' };
  }
  unplug(): void {
    this.unplugged = true;
    this.wake();
  }
  private emit(text: string): void {
    this.rx.push(this.enc.encode(text));
    this.wake();
  }
  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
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

describe('CH340 鮑率暫存器', () => {
  it('115200 與 Linux ch341 驅動相同：0xcc83、0x08', () => {
    expect(ch34xBaudRegisters(115200)).toEqual([0xcc83, 0x08]);
  });
  it('9600 依公式換算（除數降一階）', () => {
    // 1532620800/9600 = 159648 > 0xfff0 → >>3 = 19956，除數 2；0x10000-19956 = 0xb20c
    expect(ch34xBaudRegisters(9600)).toEqual([0xb282, 0x0c]);
  });
  it('篩選條件只含 WCH 晶片', () => {
    expect(CH34X_FILTERS.every((f) => f.vendorId === 0x1a86)).toBe(true);
  });
});

describe('Android 手機版：WebUSB 驅動 CH340（模擬裝置，非實機）', () => {
  it('開埠時設好 115200 8N1、不拉 DTR/RTS（避免 ESP32 重開或進燒錄模式）', async () => {
    const dev = new MockCh340Device();
    const port = new Ch34xUsbPort(dev);
    await port.open({ baudRate: 115200 });
    expect(dev.claimed).toBe(true);
    const outs = dev.controls.filter((c) => c.dir === 'out');
    expect(outs).toContainEqual({ dir: 'out', request: 0x9a, value: 0x1312, index: 0xcc83 });
    expect(outs).toContainEqual({ dir: 'out', request: 0x9a, value: 0x0f2c, index: 0x08 });
    expect(outs).toContainEqual({ dir: 'out', request: 0x9a, value: 0x2518, index: 0xc3 });
    expect(outs.at(-1)).toEqual({ dir: 'out', request: 0xa4, value: 0xffff, index: 0 });
    await port.close();
    expect(dev.claimed).toBe(false);
    expect(dev.opened).toBe(false);
  });

  it('沿用同一套握手與 READ 流程：STOP、UNITS,C、VER 後讀到豆溫', async () => {
    const dev = new MockCh340Device();
    dev.bt = 31.5;
    const serial = new WebSerialController(() => Date.now(), FAST);
    expect(await serial.requestAndConnect(new Ch34xUsbPort(dev))).toBe(true);
    await until(() => serial.snapshot.phase === 'polling' && serial.snapshot.liveBt !== null);
    expect(dev.writes.slice(0, 4)).toEqual(['STOP', 'UNITS,C', 'VER', 'READ']);
    expect(serial.snapshot.firmwareVersion).toBe('0.4');
    expect(serial.snapshot.unitsConfirmed).toBe(true);
    expect(serial.snapshot.liveBt).toBe(31.5);
    await serial.disconnectPort();
    expect(dev.claimed).toBe(false);
  });

  it('拔線時狀態變為未連線，不會卡住', async () => {
    const dev = new MockCh340Device();
    const serial = new WebSerialController(() => Date.now(), FAST);
    await serial.requestAndConnect(new Ch34xUsbPort(dev));
    await until(() => serial.snapshot.liveBt !== null);
    dev.unplug();
    await until(() => serial.snapshot.portState === 'disconnected');
  });
});
