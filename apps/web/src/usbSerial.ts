import type { SerialPortLike } from './serial';

/**
 * Android 手機用：以 WebUSB 直接驅動 CH340／CH341 USB 轉序列晶片（NodeMCU-32S 板上的晶片）。
 *
 * 手機版 Chrome 目前沒有 Web Serial（navigator.serial），但有 WebUSB（navigator.usb）。
 * CH340 不是標準 CDC-ACM 裝置，Google 的 serial polyfill 不支援，因此這裡自行送 CH34x 廠商指令，
 * 初始化順序與鮑率公式參考 Linux ch341 驅動與 usb-serial-for-android（MIT）的公開做法，未複製其程式碼。
 *
 * 限制：只在模擬裝置上做過單元測試，尚未接實機驗證。iPhone（Safari／iOS 版 Chrome）沒有 WebUSB，無法使用。
 */

/** WCH（沁恒）CH34x 系列的 USB vendor ID。 */
export const WCH_VENDOR_ID = 0x1a86;

/** WebUSB requestDevice 的篩選條件：CH340、CH341 常見的 product ID。 */
export const CH34X_FILTERS: ReadonlyArray<{ vendorId: number; productId: number }> = [
  { vendorId: WCH_VENDOR_ID, productId: 0x7523 }, // CH340
  { vendorId: WCH_VENDOR_ID, productId: 0x7522 }, // CH340K
  { vendorId: WCH_VENDOR_ID, productId: 0x5523 }, // CH341
];

// CH34x 廠商指令
const REQ_READ_VERSION = 0x5f;
const REQ_READ_REG = 0x95;
const REQ_WRITE_REG = 0x9a;
const REQ_SERIAL_INIT = 0xa1;
const REQ_MODEM_CTRL = 0xa4;
// LCR：開 RX、TX，8 個資料位元、無同位、1 個停止位元
const LCR_8N1_RXTX = 0xc3;

/** 只列出這裡用到的 WebUSB 介面，方便測試時用假裝置替換。 */
export interface UsbEndpointLike {
  endpointNumber: number;
  direction: 'in' | 'out';
  type: 'bulk' | 'interrupt' | 'isochronous';
  packetSize: number;
}

export interface UsbDeviceLike {
  vendorId: number;
  productId: number;
  opened: boolean;
  configuration: {
    configurationValue: number;
    interfaces: Array<{
      interfaceNumber: number;
      alternate: { endpoints: UsbEndpointLike[] };
    }>;
  } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  releaseInterface(n: number): Promise<void>;
  controlTransferOut(
    setup: { requestType: 'vendor'; recipient: 'device'; request: number; value: number; index: number },
    data?: BufferSource,
  ): Promise<{ status: string }>;
  controlTransferIn(
    setup: { requestType: 'vendor'; recipient: 'device'; request: number; value: number; index: number },
    length: number,
  ): Promise<{ status: string; data?: DataView }>;
  transferIn(endpointNumber: number, length: number): Promise<{ status: string; data?: DataView }>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<{ status: string }>;
}

interface WebUsbNavigator {
  usb?: {
    requestDevice: (options: { filters: ReadonlyArray<{ vendorId: number; productId?: number }> }) => Promise<UsbDeviceLike>;
    addEventListener?: (type: 'disconnect', fn: (ev: { device: UsbDeviceLike }) => void) => void;
    removeEventListener?: (type: 'disconnect', fn: (ev: { device: UsbDeviceLike }) => void) => void;
  };
}

export function isWebUsbSupported(): boolean {
  return typeof navigator !== 'undefined' && 'usb' in navigator;
}

/**
 * 計算 CH34x 鮑率暫存器值（寫入 0x1312 與 0x0f2c）。
 * 公式：factor = 1532620800 / baud，除數由 3 往下減，每次 factor 右移 3 位，直到 factor ≤ 0xfff0。
 * 115200 → [0xcc83, 0x08]，與 Linux ch341 驅動相同。
 */
export function ch34xBaudRegisters(baudRate: number): [number, number] {
  let factor: number;
  let divisor: number;
  if (baudRate === 921600) {
    divisor = 7;
    factor = 0xf300;
  } else {
    factor = Math.floor(1532620800 / baudRate);
    divisor = 3;
    while (factor > 0xfff0 && divisor > 0) {
      factor >>= 3;
      divisor--;
    }
    if (factor > 0xfff0) throw new Error(`CH340 不支援鮑率 ${baudRate}`);
    factor = 0x10000 - factor;
  }
  divisor |= 0x80; // 不設此位元時 CH341A 會等緩衝區滿才送出
  return [(factor & 0xff00) | divisor, factor & 0xff];
}

/** 把 WebUSB 上的 CH340 包裝成與 Web Serial 相同的 SerialPortLike，讓既有的握手與 READ 流程不用改。 */
export class Ch34xUsbPort implements SerialPortLike {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private iface = 0;
  private inEp = 2;
  private outEp = 2;
  private inSize = 32;
  private closed = true;
  private readonly onDisconnect = (ev: { device: UsbDeviceLike }) => {
    if (ev.device === this.device) this.closed = true;
  };

  constructor(
    readonly device: UsbDeviceLike,
    private readonly usb?: WebUsbNavigator['usb'],
  ) {}

  async open(options: { baudRate: number }): Promise<void> {
    const d = this.device;
    if (!d.opened) await d.open();
    if (!d.configuration) await d.selectConfiguration(1);
    const config = d.configuration;
    if (!config || config.interfaces.length === 0) throw new Error('找不到 CH340 的 USB 介面');
    const iface = config.interfaces[0]!;
    this.iface = iface.interfaceNumber;
    const eps = iface.alternate.endpoints.filter((e) => e.type === 'bulk');
    const inEp = eps.find((e) => e.direction === 'in');
    const outEp = eps.find((e) => e.direction === 'out');
    if (!inEp || !outEp) throw new Error('找不到 CH340 的資料端點');
    this.inEp = inEp.endpointNumber;
    this.outEp = outEp.endpointNumber;
    this.inSize = Math.max(inEp.packetSize, 32);
    try {
      await d.claimInterface(this.iface);
    } catch (e) {
      throw new Error(`無法取得 USB 裝置（可能被其他 App 占用）：${(e as Error).message}`);
    }

    // 初始化順序：讀版本 → 序列初始化 → 鮑率 → 線路設定 8N1 → 再設一次鮑率 → DTR/RTS
    await this.controlIn(REQ_READ_VERSION, 0, 0);
    await this.controlOut(REQ_SERIAL_INIT, 0, 0);
    await this.setBaud(options.baudRate);
    await this.controlIn(REQ_READ_REG, 0x2518, 0);
    await this.controlOut(REQ_WRITE_REG, 0x2518, LCR_8N1_RXTX);
    await this.controlIn(REQ_READ_REG, 0x0706, 0);
    await this.controlOut(REQ_SERIAL_INIT, 0x501f, 0xd90a);
    await this.setBaud(options.baudRate);
    // DTR、RTS 都不拉：ESP32 板子的自動重置電路因此不會讓晶片重開或進入燒錄模式
    await this.controlOut(REQ_MODEM_CTRL, 0xffff, 0);

    this.closed = false;
    this.usb?.addEventListener?.('disconnect', this.onDisconnect);
    this.readable = this.makeReadable();
    this.writable = this.makeWritable();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.usb?.removeEventListener?.('disconnect', this.onDisconnect);
    try {
      await this.device.releaseInterface(this.iface);
    } catch {
      // 拔線後 release 會失敗，忽略
    }
    try {
      await this.device.close();
    } catch {
      // ignore
    }
    this.readable = null;
    this.writable = null;
  }

  private async setBaud(baudRate: number): Promise<void> {
    const [v1, v2] = ch34xBaudRegisters(baudRate);
    await this.controlOut(REQ_WRITE_REG, 0x1312, v1);
    await this.controlOut(REQ_WRITE_REG, 0x0f2c, v2);
  }

  private async controlOut(request: number, value: number, index: number): Promise<void> {
    const r = await this.device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request, value, index });
    if (r.status !== 'ok') throw new Error(`CH340 設定失敗（指令 0x${request.toString(16)}）`);
  }

  private async controlIn(request: number, value: number, index: number): Promise<void> {
    const r = await this.device.controlTransferIn({ requestType: 'vendor', recipient: 'device', request, value, index }, 2);
    if (r.status !== 'ok') throw new Error(`CH340 回應異常（指令 0x${request.toString(16)}）`);
  }

  private makeReadable(): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        // 一直讀到有資料為止；拔線或關閉時讓串流出錯，上層會留下缺口並顯示斷線
        while (true) {
          if (this.closed) {
            controller.error(new Error('USB 已中斷'));
            return;
          }
          let r: { status: string; data?: DataView };
          try {
            r = await this.device.transferIn(this.inEp, this.inSize);
          } catch (e) {
            controller.error(e);
            return;
          }
          if (r.status === 'stall') {
            controller.error(new Error('USB 讀取停滯'));
            return;
          }
          if (r.data && r.data.byteLength > 0) {
            controller.enqueue(new Uint8Array(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength)));
            return;
          }
        }
      },
      cancel: () => {
        this.closed = true;
      },
    });
  }

  private makeWritable(): WritableStream<Uint8Array> {
    return new WritableStream<Uint8Array>({
      write: async (chunk) => {
        if (this.closed) throw new Error('USB 已中斷');
        const r = await this.device.transferOut(this.outEp, new Uint8Array(chunk));
        if (r.status !== 'ok') throw new Error('USB 寫入失敗');
      },
    });
  }
}

/** 跳出 Chrome 的 USB 裝置選單，讓使用者選 ESP32（CH340）。 */
export async function requestCh34xPort(): Promise<Ch34xUsbPort> {
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as unknown as WebUsbNavigator;
  if (!nav.usb) throw new Error('此瀏覽器不支援 WebUSB，請改用電腦版 Chrome／Edge，或 Android 版 Chrome');
  const device = await nav.usb.requestDevice({ filters: CH34X_FILTERS });
  return new Ch34xUsbPort(device, nav.usb);
}
