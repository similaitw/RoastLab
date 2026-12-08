export type SmoothingMethod = 'none' | 'ema' | 'sma' | 'median';

export interface SmoothingOptions {
  /**
   * 平滑方式：
   * - none＝原始值
   * - ema＝指數移動平均（依實際時間間隔換算係數）
   * - sma＝時間視窗簡單移動平均
   * - median＝時間視窗中位數（抗單點突波）
   */
  method: SmoothingMethod;
  /**
   * 平滑視窗（秒），預設 3 秒，允許 0.5–30 秒。
   * SMA／中位數取 (t − 視窗, t] 內的有效值；EMA 時間常數 τ＝視窗／2，
   * 使 EMA 與同視窗 SMA 的平均延遲相同（皆約為視窗的一半）。
   */
  windowS?: number;
}

export const SMOOTHING_WINDOW_MIN_S = 0.5;
export const SMOOTHING_WINDOW_MAX_S = 30;

export const DEFAULT_SMOOTHING_OPTIONS: Required<SmoothingOptions> = {
  method: 'ema',
  windowS: 3,
};

const isValid = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

export function resolveSmoothingOptions(opts: Partial<SmoothingOptions> = {}): Required<SmoothingOptions> {
  const method = opts.method ?? DEFAULT_SMOOTHING_OPTIONS.method;
  const windowS = opts.windowS ?? DEFAULT_SMOOTHING_OPTIONS.windowS;
  if (!['none', 'ema', 'sma', 'median'].includes(method)) {
    throw new RangeError(`未知平滑方式 ${String(method)}`);
  }
  if (!(Number.isFinite(windowS) && windowS >= SMOOTHING_WINDOW_MIN_S && windowS <= SMOOTHING_WINDOW_MAX_S)) {
    throw new RangeError(`平滑視窗需介於 ${SMOOTHING_WINDOW_MIN_S}–${SMOOTHING_WINDOW_MAX_S} 秒，收到 ${windowS}`);
  }
  return { method, windowS };
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * 即時溫度平滑濾波器（依實際時間戳計算，不假定固定 500ms 取樣）。
 * - 只使用現在與過去的資料（因果濾波），適合即時曲線與 RoR。
 * - 原始資料唯讀：平滑值只供顯示與 RoR，絕不覆寫原始樣本。
 * - 遇到 null（斷偶／逾時／無效值）回傳 null，不補值、不轉 0。
 * - 最後一筆有效值距今超過一個視窗時重設狀態，避免斷線恢復後被舊溫度拉偏。
 */
export class TemperatureSmoother {
  private readonly opts: Required<SmoothingOptions>;
  private readonly windowMs: number;
  private emaState: number | null = null;
  private lastValidMs: number | null = null;
  private readonly buf: Array<{ t: number; v: number }> = [];

  constructor(options: Partial<SmoothingOptions> = {}) {
    this.opts = resolveSmoothingOptions(options);
    this.windowMs = this.opts.windowS * 1000;
  }

  reset(): void {
    this.emaState = null;
    this.lastValidMs = null;
    this.buf.length = 0;
  }

  push(elapsedMs: number, value: number | null): number | null {
    if (this.lastValidMs !== null && elapsedMs - this.lastValidMs > this.windowMs) {
      this.reset();
    }
    if (!isValid(value)) return null;
    if (this.opts.method === 'none') {
      this.lastValidMs = elapsedMs;
      return value;
    }

    if (this.opts.method === 'ema') {
      if (this.emaState === null || this.lastValidMs === null) {
        this.emaState = value;
      } else {
        const dt = Math.max(0, elapsedMs - this.lastValidMs);
        const tau = this.windowMs / 2;
        const a = 1 - Math.exp(-dt / tau);
        this.emaState = this.emaState + a * (value - this.emaState);
      }
      this.lastValidMs = elapsedMs;
      return this.emaState;
    }

    this.lastValidMs = elapsedMs;
    this.buf.push({ t: elapsedMs, v: value });
    while (this.buf.length > 0 && this.buf[0]!.t <= elapsedMs - this.windowMs) this.buf.shift();
    const vals = this.buf.map((p) => p.v);
    if (this.opts.method === 'median') return median(vals);
    return vals.reduce((acc, v) => acc + v, 0) / vals.length;
  }
}

/** 批次平滑一組 (時間, 溫度) 序列；長度與 null 位置與輸入一致。 */
export function smoothSeries(
  points: readonly { t_ms: number; value: number | null }[],
  options: Partial<SmoothingOptions> = {},
): (number | null)[] {
  const smoother = new TemperatureSmoother(options);
  return points.map((p) => smoother.push(p.t_ms, p.value));
}
