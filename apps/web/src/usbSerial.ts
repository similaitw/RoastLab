import type { SerialPortLike } from './serial';

/**
 * Android 手機用：以 WebUSB 直接驅動 ESP32 板上的 USB 轉序列晶片。
 *
 * 手機版 Chrome 的 Web Serial（navigator.serial）在多數手機上只找得到藍牙裝置，
 * 找不到 OTG 接上的 USB 晶片，所以 Android 一律改用 WebUSB（navigator.usb）。
 * 支援三類晶片：
 * - CH340／CH341（WCH，廠商指令）
 * - CP2102／CP2104 等 CP210x（Silicon Labs，廠商指令）
 * - 標準 CDC-ACM：CH9102、CH343、ESP32-S2/S3/C3 內建 USB 等
 * 初始化指令參考 Linux ch341、cp210x、cdc-acm 驅動與 usb-serial-for-android（MIT）的公開做法，未複製其程式碼。
 *
 * 限制：只在模擬裝置上做過單元測試，尚未接實機驗證。iPhone（Safari／iOS 版 Chrome）沒有 WebUSB，無法使用。
 */

export type UsbSerialDriver = 'ch34x' | 'cp210x' | 'cdc-acm';

/** WCH（沁恒）晶片的 USB vendor ID。 */
export const WCH_VENDOR_ID = 0x1a86;
/** Silicon Labs 晶片的 USB vendor ID。 */
export const SILABS_VENDOR_ID = 0x10c4;
/** Espressif（ESP32-S2/S3/C3 內建 USB）的 USB vendor ID。 */
export const ESPRESSIF_VENDOR_ID = 0x303a;

const CH34X_PRODUCTS = [0x7523, 0x7522, 0x5523];
const CP210X_PRODUCTS = [0xea60, 0xea70, 0xea71, 0xea80];
const CDC_CLASS_COMM = 0x02;
const CDC_CLASS_DATA = 0x0a;

/** WebUSB requestDevice 的篩選條件：ESP32 開發板常見的 USB 轉序列晶片。 */
export const USB_SERIAL_FILTERS: ReadonlyArray<{ vendorId: number; productId?: number }> = [
  ...CH34X_PRODUCTS.map((productId) => ({ vendorId: WCH_VENDOR_ID, productId })),
  { vendorId: WCH_VENDOR_ID, productId: 0x55d4 }, // CH9102
  { vendorId: WCH_VENDOR_ID, productId: 0x55d3 }, // CH343
  ...CP210X_PRODUCTS.map((productId) => ({ vendorId: SILABS_VENDOR_ID, productId })),
  { vendorId: ESPRESSIF_VENDOR_ID },
];

/** 舊名稱：只含 CH340／CH341。 */
export const CH34X_FILTERS = CH34X_PRODUCTS.map((productId) => ({ vendorId: WCH_VENDOR_ID, productId }));

type ControlSetup = {
  requestType: 'vendor' | 'class' | 'standard';
  recipient: 'device' | 'interface' | 'endpoint' | 'other';
  request: number;
  value: number;
  index: number;
};

/** 只列出這裡用到的 WebUSB 介面，方便測試時用假裝置替換。 */
export interface UsbEndpointLike {
  endpointNumber: number;
  direction: 'in' | 'out';
  type: 'bulk' | 'interrupt' | 'isochronous';
  packetSize: number;
}

export interface UsbInterfaceLike {
  interfaceNumber: number;
  alternate: { interfaceClass?: number; endpoints: UsbEndpointLike[] };
}

export interface UsbDeviceLike {
  vendorId: number;
  productId: number;
  productName?: string;
  opened: boolean;
  configuration: { configurationValue: number; interfaces: UsbInterfaceLike[] } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  releaseInterface(n: number): Promise<void>;
  controlTransferOut(setup: ControlSetup, data?: BufferSource): Promise<{ status: string }>;
  controlTransferIn(setup: ControlSetup, length: number): Promise<{ status: string; data?: DataView }>;
  transferIn(endpointNumber: number, length: number): Promise<{ status: string; data?: DataView }>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<{ status: string }>;
}

type UsbApi = {
  requestDevice: (options: { filters: ReadonlyArray<{ vendorId?: number; productId?: number }> }) => Promise<UsbDeviceLike>;
  addEventListener?: (type: 'disconnect', fn: (ev: { device: UsbDeviceLike }) => void) => void;
  removeEventListener?: (type: 'disconnect', fn: (ev: { device: UsbDeviceLike }) => void) => void;
};

interface WebUsbNavigator {
  usb?: UsbApi;
}

export function isWebUsbSupported(): boolean {
  return typeof navigator !== 'undefined' && 'usb' in navigator;
}

/** 是否為 Android（手機或平板）。 */
export function isAndroid(): boolean {
  if (typeof navigator === 'undefined') return false;
  const uaData = (navigator as unknown as { userAgentData?: { platform?: string } }).userAgentData;
  if (uaData?.platform) return /android/i.test(uaData.platform);
  return /android/i.test(navigator.userAgent ?? '');
}

const hex4 = (n: number) => n.toString(16).padStart(4, '0');

/** 依 VID／PID 與介面類別判斷要用哪種驅動；認不得時回傳 null。 */
export function detectUsbSerialDriver(
  device: Pick<UsbDeviceLike, 'vendorId' | 'productId' | 'configuration'>,
): UsbSerialDriver | null {
  if (device.vendorId === WCH_VENDOR_ID && CH34X_PRODUCTS.includes(device.productId)) return 'ch34x';
  if (device.vendorId === SILABS_VENDOR_ID && CP210X_PRODUCTS.includes(device.productId)) return 'cp210x';
  const ifaces = device.configuration?.interfaces ?? [];
  if (ifaces.some((i) => i.alternate.interfaceClass === CDC_CLASS_DATA)) return 'cdc-acm';
  if (device.vendorId === WCH_VENDOR_ID || device.vendorId === ESPRESSIF_VENDOR_ID) return 'cdc-acm';
  return null;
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

function le32(n: number): Uint8Array {
  return new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]);
}

export function unsupportedChipMessage(device: Pick<UsbDeviceLike, 'vendorId' | 'productId' | 'productName'>): string {
  const name = device.productName ? `「${device.productName}」` : '';
  return `這個 USB 晶片${name}（VID:PID ${hex4(device.vendorId)}:${hex4(device.productId)}）目前不支援，請把這串號碼回報給開發者`;
}

/**
 * 把 WebUSB 上的 USB 轉序列晶片包裝成與 Web Serial 相同的 SerialPortLike，
 * 讓既有的握手與 READ 流程不用改。
 * DTR、RTS 一律不拉（Espressif 內建 USB 例外，只拉 DTR），避免 ESP32 自動重置電路讓晶片重開或進燒錄模式。
 */
export class UsbSerialPort implements SerialPortLike {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  readonly driver: UsbSerialDriver | null;
  private claimed: number[] = [];
  private ctrlIface = 0;
  private inEp = 2;
  private outEp = 2;
  private inSize = 64;
  private closed = true;
  private readonly onDisconnect = (ev: { device: UsbDeviceLike }) => {
    if (ev.device === this.device) this.closed = true;
  };

  constructor(
    readonly device: UsbDeviceLike,
    private readonly usb?: UsbApi,
    driver?: UsbSerialDriver,
  ) {
    this.driver = driver ?? detectUsbSerialDriver(device);
  }

  async open(options: { baudRate: number }): Promise<void> {
    const d = this.device;
    if (!d.opened) await d.open();
    if (!d.configuration) await d.selectConfiguration(1);
    const config = d.configuration;
    if (!config || config.interfaces.length === 0) throw new Error('找不到 USB 晶片的介面');
    const driver = this.driver ?? detectUsbSerialDriver(d);
    if (!driver) {
      try {
        await d.close();
      } catch {
        // ignore
      }
      throw new Error(unsupportedChipMessage(d));
    }

    // 資料介面：有 bulk in／out 端點的那一個（CDC 為 class 0x0a，CH340／CP210x 只有一個介面）
    const dataIface =
      config.interfaces.find((i) => i.alternate.interfaceClass === CDC_CLASS_DATA) ??
      config.interfaces.find((i) => i.alternate.endpoints.some((e) => e.type === 'bulk'));
    if (!dataIface) throw new Error('找不到 USB 晶片的資料端點');
    const eps = dataIface.alternate.endpoints.filter((e) => e.type === 'bulk');
    const inEp = eps.find((e) => e.direction === 'in');
    const outEp = eps.find((e) => e.direction === 'out');
    if (!inEp || !outEp) throw new Error('找不到 USB 晶片的資料端點');
    this.inEp = inEp.endpointNumber;
    this.outEp = outEp.endpointNumber;
    this.inSize = Math.max(inEp.packetSize, 64);

    const commIface =
      driver === 'cdc-acm' ? config.interfaces.find((i) => i.alternate.interfaceClass === CDC_CLASS_COMM) : undefined;
    this.ctrlIface = commIface?.interfaceNumber ?? dataIface.interfaceNumber;
    for (const n of [...new Set([this.ctrlIface, dataIface.interfaceNumber])]) {
      try {
        await d.claimInterface(n);
        this.claimed.push(n);
      } catch (e) {
        throw new Error(`無法取得 USB 裝置（可能被其他 App 占用）：${(e as Error).message}`);
      }
    }

    if (driver === 'ch34x') await this.initCh34x(options.baudRate);
    else if (driver === 'cp210x') await this.initCp210x(options.baudRate);
    else await this.initCdcAcm(options.baudRate);

    this.closed = false;
    this.usb?.addEventListener?.('disconnect', this.onDisconnect);
    this.readable = this.makeReadable();
    this.writable = this.makeWritable();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.usb?.removeEventListener?.('disconnect', this.onDisconnect);
    if (this.driver === 'cp210x' && this.claimed.length > 0) {
      try {
        await this.out('vendor', 0x00, 0x0000); // IFC_ENABLE 關閉
      } catch {
        // ignore
      }
    }
    for (const n of this.claimed) {
      try {
        await this.device.releaseInterface(n);
      } catch {
        // 拔線後 release 會失敗，忽略
      }
    }
    this.claimed = [];
    try {
      await this.device.close();
    } catch {
      // ignore
    }
    this.readable = null;
    this.writable = null;
  }

  // ---- CH340／CH341：讀版本 → 序列初始化 → 鮑率 → 線路設定 8N1 → 再設一次鮑率 → DTR/RTS ----
  private async initCh34x(baudRate: number): Promise<void> {
    await this.vin(0x5f, 0, 0);
    await this.vout(0xa1, 0, 0);
    await this.ch34xBaud(baudRate);
    await this.vin(0x95, 0x2518, 0);
    await this.vout(0x9a, 0x2518, 0xc3); // LCR：開 RX、TX，8N1
    await this.vin(0x95, 0x0706, 0);
    await this.vout(0xa1, 0x501f, 0xd90a);
    await this.ch34xBaud(baudRate);
    await this.vout(0xa4, 0xffff, 0); // DTR、RTS 都不拉（位元反相）
  }

  private async ch34xBaud(baudRate: number): Promise<void> {
    const [v1, v2] = ch34xBaudRegisters(baudRate);
    await this.vout(0x9a, 0x1312, v1);
    await this.vout(0x9a, 0x0f2c, v2);
  }

  private async vout(request: number, value: number, index: number): Promise<void> {
    const r = await this.device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request, value, index });
    if (r.status !== 'ok') throw new Error(`USB 晶片設定失敗（指令 0x${request.toString(16)}）`);
  }

  private async vin(request: number, value: number, index: number): Promise<void> {
    const r = await this.device.controlTransferIn({ requestType: 'vendor', recipient: 'device', request, value, index }, 2);
    if (r.status !== 'ok') throw new Error(`USB 晶片回應異常（指令 0x${request.toString(16)}）`);
  }

  // ---- CP210x：開啟介面 → 8N1 → 鮑率 → DTR/RTS 不拉 ----
  private async initCp210x(baudRate: number): Promise<void> {
    await this.out('vendor', 0x00, 0x0001); // IFC_ENABLE
    await this.out('vendor', 0x03, 0x0800); // SET_LINE_CTL：8 位元、無同位、1 停止位元
    await this.out('vendor', 0x1e, 0, le32(baudRate)); // SET_BAUDRATE
    await this.out('vendor', 0x07, 0x0300); // SET_MHS：DTR、RTS 都設為不拉
  }

  // ---- CDC-ACM：SET_LINE_CODING → SET_CONTROL_LINE_STATE ----
  private async initCdcAcm(baudRate: number): Promise<void> {
    const coding = new Uint8Array(7);
    coding.set(le32(baudRate), 0);
    coding[4] = 0; // 1 停止位元
    coding[5] = 0; // 無同位
    coding[6] = 8; // 8 個資料位元
    await this.out('class', 0x20, 0, coding);
    // Espressif 內建 USB 需要 DTR 才會送資料；外接晶片的板子不拉，避免自動重置
    const lines = this.device.vendorId === ESPRESSIF_VENDOR_ID ? 0x01 : 0x00;
    await this.out('class', 0x22, lines);
  }

  private async out(requestType: 'vendor' | 'class', request: number, value: number, data?: Uint8Array): Promise<void> {
    const r = await this.device.controlTransferOut(
      { requestType, recipient: 'interface', request, value, index: this.ctrlIface },
      data ? new Uint8Array(data) : undefined,
    );
    if (r.status !== 'ok') throw new Error(`USB 晶片設定失敗（指令 0x${request.toString(16)}）`);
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

/** 舊名稱，保留給既有程式與測試：強制使用 CH340 驅動。 */
export class Ch34xUsbPort extends UsbSerialPort {
  constructor(device: UsbDeviceLike, usb?: UsbApi) {
    super(device, usb, 'ch34x');
  }
}

/**
 * 跳出 Chrome 的 USB 裝置選單讓使用者選 ESP32。
 * allDevices=true 時列出手機看得到的所有 USB 裝置，用來查出不在清單內的晶片型號。
 */
export async function requestUsbSerialPort(allDevices = false): Promise<UsbSerialPort> {
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as unknown as WebUsbNavigator;
  if (!nav.usb) throw new Error('此瀏覽器不支援 WebUSB，請改用電腦版 Chrome／Edge，或 Android 版 Chrome');
  const device = await nav.usb.requestDevice({ filters: allDevices ? [] : USB_SERIAL_FILTERS });
  return new UsbSerialPort(device, nav.usb);
}

/** 舊名稱。 */
export const requestCh34xPort = (): Promise<UsbSerialPort> => requestUsbSerialPort(false);
