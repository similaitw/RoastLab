import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSerialController, usbConnectMode } from '../src/serial';
import {
  CH34X_FILTERS,
  Ch34xUsbPort,
  USB_SERIAL_FILTERS,
  UsbSerialPort,
  ch34xBaudRegisters,
  detectUsbSerialDriver,
  type UsbDeviceLike,
} from '../src/usbSerial';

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

type AnySetup = { requestType: string; recipient: string; request: number; value: number; index: number };

/** 模擬 CP2102 板子：只有一個介面，指令送到介面。 */
class MockCp2102Device extends MockCh340Device {
  sent: Array<{ requestType: string; recipient: string; request: number; value: number; index: number; data: number[] }> = [];
  constructor() {
    super();
    this.vendorId = 0x10c4;
    this.productId = 0xea60;
  }
  override async controlTransferOut(setup: AnySetup, data?: BufferSource): Promise<{ status: string }> {
    const bytes = data ? Array.from(new Uint8Array(data as ArrayBuffer)) : [];
    this.sent.push({ ...setup, data: bytes });
    return { status: 'ok' };
  }
}

/** 模擬 CH9102（標準 CDC-ACM）：通訊介面 0 + 資料介面 1。 */
class MockCdcDevice extends MockCp2102Device {
  claimedSet = new Set<number>();
  constructor(vendorId = 0x1a86, productId = 0x55d4) {
    super();
    this.vendorId = vendorId;
    this.productId = productId;
  }
  override async selectConfiguration(): Promise<void> {
    this.configuration = {
      configurationValue: 1,
      interfaces: [
        {
          interfaceNumber: 0,
          alternate: {
            interfaceClass: 0x02,
            endpoints: [{ endpointNumber: 3, direction: 'in', type: 'interrupt', packetSize: 8 }],
          },
        },
        {
          interfaceNumber: 1,
          alternate: {
            interfaceClass: 0x0a,
            endpoints: [
              { endpointNumber: 2, direction: 'in', type: 'bulk', packetSize: 64 },
              { endpointNumber: 2, direction: 'out', type: 'bulk', packetSize: 64 },
            ],
          },
        },
      ],
    };
  }
  override async claimInterface(n?: number): Promise<void> {
    this.claimedSet.add(n ?? -1);
    this.claimed = true;
  }
}

describe('其他常見晶片（模擬裝置，非實機）', () => {
  it('篩選清單包含 CH340、CH9102、CP2102 與 Espressif', () => {
    const has = (v: number, p?: number) => USB_SERIAL_FILTERS.some((f) => f.vendorId === v && f.productId === p);
    expect(has(0x1a86, 0x7523)).toBe(true);
    expect(has(0x1a86, 0x55d4)).toBe(true);
    expect(has(0x10c4, 0xea60)).toBe(true);
    expect(has(0x303a)).toBe(true);
  });

  it('依 VID／PID 與介面判斷驅動', () => {
    expect(detectUsbSerialDriver({ vendorId: 0x1a86, productId: 0x7523, configuration: null })).toBe('ch34x');
    expect(detectUsbSerialDriver({ vendorId: 0x10c4, productId: 0xea60, configuration: null })).toBe('cp210x');
    expect(detectUsbSerialDriver({ vendorId: 0x1a86, productId: 0x55d4, configuration: null })).toBe('cdc-acm');
    expect(detectUsbSerialDriver({ vendorId: 0x0403, productId: 0x6001, configuration: null })).toBeNull();
  });

  it('CP2102：開介面、8N1、115200、DTR/RTS 不拉，並能讀到豆溫', async () => {
    const dev = new MockCp2102Device();
    dev.bt = 42;
    const serial = new WebSerialController(() => Date.now(), FAST);
    expect(await serial.requestAndConnect(new UsbSerialPort(dev))).toBe(true);
    await until(() => serial.snapshot.liveBt !== null);
    expect(serial.snapshot.liveBt).toBe(42);
    const reqs = dev.sent.map((c) => [c.requestType, c.recipient, c.request, c.value]);
    expect(reqs).toEqual([
      ['vendor', 'interface', 0x00, 0x0001],
      ['vendor', 'interface', 0x03, 0x0800],
      ['vendor', 'interface', 0x1e, 0],
      ['vendor', 'interface', 0x07, 0x0300],
    ]);
    expect(dev.sent[2]?.data).toEqual([0x00, 0xc2, 0x01, 0x00]); // 115200 little-endian
    await serial.disconnectPort();
    expect(dev.sent.at(-1)).toMatchObject({ request: 0x00, value: 0 });
  });

  it('CH9102（CDC-ACM）：設 115200 8N1、不拉 DTR，握手後讀到豆溫', async () => {
    const dev = new MockCdcDevice();
    dev.bt = 55.25;
    const serial = new WebSerialController(() => Date.now(), FAST);
    expect(await serial.requestAndConnect(new UsbSerialPort(dev))).toBe(true);
    await until(() => serial.snapshot.liveBt !== null);
    expect(serial.snapshot.liveBt).toBe(55.25);
    expect([...dev.claimedSet].sort()).toEqual([0, 1]);
    expect(dev.sent[0]).toMatchObject({ requestType: 'class', recipient: 'interface', request: 0x20, index: 0 });
    expect(dev.sent[0]?.data).toEqual([0x00, 0xc2, 0x01, 0x00, 0, 0, 8]);
    expect(dev.sent[1]).toMatchObject({ requestType: 'class', request: 0x22, value: 0x00 });
    await serial.disconnectPort();
  });

  it('不認得的晶片：顯示 VID:PID 讓使用者回報', async () => {
    const dev = new MockCh340Device();
    dev.vendorId = 0x0403;
    dev.productId = 0x6001;
    const serial = new WebSerialController(() => Date.now(), FAST);
    expect(await serial.requestAndConnect(new UsbSerialPort(dev))).toBe(false);
    expect(serial.snapshot.errorText).toContain('0403:6001');
  });
});

describe('Android 一律走 WebUSB', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('Android 版 Chrome 同時有 serial 與 usb 時選 WebUSB（serial 清單找不到 OTG 晶片）', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) Chrome/146.0 Mobile Safari/537.36',
      serial: {},
      usb: {},
    });
    expect(usbConnectMode()).toBe('webusb');
  });

  it('電腦版 Chrome 仍用 Web Serial', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/146.0 Safari/537.36',
      serial: {},
      usb: {},
    });
    expect(usbConnectMode()).toBe('web-serial');
  });

  it('Android 按連接時呼叫 WebUSB 選單，不呼叫 serial.requestPort', async () => {
    const dev = new MockCh340Device();
    const requestPort = vi.fn();
    const requestDevice = vi.fn(async () => dev);
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/146.0 Mobile',
      serial: { requestPort },
      usb: { requestDevice },
    });
    const serial = new WebSerialController(() => Date.now(), FAST);
    expect(await serial.requestAndConnect()).toBe(true);
    expect(requestPort).not.toHaveBeenCalled();
    expect(requestDevice).toHaveBeenCalledWith({ filters: USB_SERIAL_FILTERS });
    await until(() => serial.snapshot.liveBt !== null);
    await serial.disconnectPort();
  });

  it('「列出全部 USB 裝置」用空篩選條件', async () => {
    const dev = new MockCh340Device();
    const requestDevice = vi.fn(async () => dev);
    vi.stubGlobal('navigator', { userAgent: 'Android', usb: { requestDevice } });
    const serial = new WebSerialController(() => Date.now(), FAST);
    expect(await serial.requestAndConnect(undefined, { allUsb: true })).toBe(true);
    expect(requestDevice).toHaveBeenCalledWith({ filters: [] });
    await serial.disconnectPort();
  });
});
