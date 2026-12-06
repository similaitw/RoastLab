import type { Channel, RoastState, SensorFault } from '@roastlab/protocol';

/** LCD 1602 版面 v0.1，規格見 HARDWARE.md。每行固定 16 字元，僅使用 ASCII。 */
export const LCD_COLS = 16;

export interface LcdInput {
  state: RoastState;
  bt: number | null;
  et: number | null;
  xt: number | null;
  faults?: Partial<Record<Channel, SensorFault>>;
  /** BT RoR °C/min */
  btRor: number | null;
  /** 批次經過毫秒 */
  elapsedMs: number;
  chargeMs: number | null;
  dryEndMs: number | null;
  fcStartMs: number | null;
  dropMs: number | null;
  wifiClients: number;
  usb: boolean;
  storageOk: boolean;
  /** 單調秒數，用於第 2 行輪替 */
  clockS: number;
  /**
   * 選用通道是否啟用（未安裝探棒時關閉）；省略視為啟用。BT 為必要通道，不可關閉。
   * 關閉的通道不顯示、不發出故障警示；原始資料照常記錄。
   */
  enabled?: Partial<Record<'et' | 'xt', boolean>>;
}

export const isEnabled = (input: Pick<LcdInput, 'enabled'>, ch: Channel): boolean =>
  ch === 'bt' || input.enabled?.[ch] !== false;

export const PAGE_SECONDS = 3;

const FAULT_TEXT: Record<SensorFault, string> = {
  open: 'OPEN',
  short_gnd: 'SHORT',
  short_vcc: 'SHORT',
  no_response: 'ERR',
  out_of_range: 'ERR',
};

/** 溫度 5 字元；無效值不得顯示 0。 */
export function formatTemp(value: number | null, fault?: SensorFault): string {
  if (value === null || !Number.isFinite(value)) return (fault ? FAULT_TEXT[fault] : '--.-').padStart(5);
  const text = value.toFixed(1);
  return (text.length <= 5 ? text : String(Math.round(value))).padStart(5).slice(-5);
}

/** RoR 5 字元，帶正負號。 */
export function formatRoR(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ' --.-';
  const sign = value < 0 ? '-' : '+';
  const abs = Math.min(Math.abs(value), 999);
  // 先四捨五入再判斷位數，避免 99.96 變成 "+100.0"
  const rounded = Math.round(abs * 10) / 10;
  const body = rounded < 100 ? rounded.toFixed(1) : String(Math.round(abs));
  return `${sign}${body}`.padStart(5);
}

/** 時間 5 字元：入豆後 mm:ss（下豆後凍結為總烘焙時間）；入豆前 P 開頭的監測時間。 */
export function formatTime(input: Pick<LcdInput, 'elapsedMs' | 'chargeMs' | 'dropMs' | 'state'>): string {
  if (input.state === 'IDLE') return '--:--';
  if (input.chargeMs === null) {
    const s = Math.floor(input.elapsedMs / 1000);
    const m = Math.floor(s / 60);
    return (m < 10 ? `P${m}:${String(s % 60).padStart(2, '0')}` : `P${Math.min(m, 999)}m`).padEnd(5);
  }
  const end = input.dropMs ?? input.elapsedMs;
  const s = Math.max(0, Math.floor((end - input.chargeMs) / 1000));
  const m = Math.min(99, Math.floor(s / 60));
  const sec = m === 99 && s >= 100 * 60 ? 59 : s % 60;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function phaseCode(input: Pick<LcdInput, 'state' | 'elapsedMs' | 'dryEndMs' | 'fcStartMs'>): string {
  switch (input.state) {
    case 'IDLE':
      return 'IDL';
    case 'PREHEAT':
      return 'PRE';
    case 'COOLING':
      return 'COL';
    case 'DONE':
      return 'END';
    case 'ROASTING':
      if (input.fcStartMs !== null && input.elapsedMs >= input.fcStartMs) return 'DEV';
      if (input.dryEndMs !== null && input.elapsedMs >= input.dryEndMs) return 'MAI';
      return 'DRY';
  }
}

function connection(input: Pick<LcdInput, 'wifiClients' | 'usb'>): string {
  if (input.wifiClients > 0) return `W${Math.min(9, input.wifiClients)}`;
  return input.usb ? 'U ' : '--';
}

/** 警示文字；無警示為 null。 */
export function alertText(input: Pick<LcdInput, 'faults' | 'storageOk' | 'enabled'>): string | null {
  const parts: string[] = [];
  for (const ch of ['bt', 'et', 'xt'] as const) {
    if (!isEnabled(input, ch)) continue;
    const f = input.faults?.[ch];
    if (f) parts.push(`${ch.toUpperCase()} ${FAULT_TEXT[f]}`);
  }
  if (!input.storageOk) parts.push('SD ERR');
  return parts.length > 0 ? `!${parts.join(' ')}` : null;
}

const fit = (s: string) => s.padEnd(LCD_COLS).slice(0, LCD_COLS);

/**
 * 第 2 行主頁第一欄：ET 啟用時顯示 ET；ET 關閉而 XT 啟用時改顯示 XT；兩者皆關閉時留白。
 * 副頁：主頁未顯示 XT 且 XT 啟用時顯示 XT 與 SD；否則只顯示 SD 狀態。
 */
export function formatLcd(input: LcdInput): [string, string] {
  const f = input.faults ?? {};
  const et = isEnabled(input, 'et');
  const xt = isEnabled(input, 'xt');
  const line1 = `B${formatTemp(input.bt, f.bt)} R${formatRoR(input.btRor)} ${connection(input)}`;
  const first = et ? `E${formatTemp(input.et, f.et)}` : xt ? `X${formatTemp(input.xt, f.xt)}` : ' '.repeat(6);
  const main = `${first} ${formatTime(input)} ${phaseCode(input)}`;
  const alert = alertText(input);
  const secondPage = Math.floor(input.clockS / PAGE_SECONDS) % 2 === 1;
  const sd = input.storageOk ? 'SD OK' : 'SD ERR';
  const sub = alert ?? (et && xt ? `X${formatTemp(input.xt, f.xt)} ${sd}` : sd);
  return [fit(line1), fit(secondPage ? sub : main)];
}
