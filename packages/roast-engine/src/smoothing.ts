export type SmoothingMethod = 'none' | 'ema' | 'sma';

export interface SmoothingOptions {
  /** 平滑方式：none＝原始值；ema＝指數移動平均；sma＝簡單移動平均。 */
  method: SmoothingMethod;
  /** EMA 平滑係數 α ∈ (0, 1]；越小越平滑，1 等同不平滑。預設 0.35。 */
  alpha?: number;
  /** SMA 視窗點數（整數 1–120），1 等同不平滑。預設 5（500ms 取樣約 2.5 秒）。 */
  windowPoints?: number;
}

export const DEFAULT_SMOOTHING_OPTIONS: Required<SmoothingOptions> = {
  method: 'ema',
  alpha: 0.35,
  windowPoints: 5,
};

const isValid = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v);

export function resolveSmoothingOptions(opts: Partial<SmoothingOptions> = {}): Required<SmoothingOptions> {
  const method = opts.method ?? DEFAULT_SMOOTHING_OPTIONS.method;
  const alpha = opts.alpha ?? DEFAULT_SMOOTHING_OPTIONS.alpha;
  const windowPoints = opts.windowPoints ?? DEFAULT_SMOOTHING_OPTIONS.windowPoints;
  if (!(alpha > 0 && alpha <= 1 && Number.isFinite(alpha))) {
    throw new RangeError(`EMA alpha 需介於 (0, 1]，收到 ${alpha}`);
  }
  if (!Number.isInteger(windowPoints) || windowPoints < 1 || windowPoints > 120) {
    throw new RangeError(`SMA windowPoints 需為 1–120 的整數，收到 ${windowPoints}`);
  }
  return { method, alpha, windowPoints };
}

/**
 * 即時溫度平滑濾波器（EMA / SMA）。
 * - 原始資料唯讀，平滑僅用於即時曲線與 RoR 降噪，絕不覆寫原始樣本。
 * - 遇到 null（斷偶／無效值）時立即回傳 null，不補值、不轉 0；
 *   連續缺值達 resetAfterNulls 筆（預設 6 筆＝3 秒）時重設內部狀態，避免恢復後被斷線前的舊溫度拉偏。
 */
export class TemperatureSmoother {
  private readonly opts: Required<SmoothingOptions>;
  private emaState: number | null = null;
  private readonly smaWindow: number[] = [];
  private nullStreak = 0;
  private readonly resetAfterNulls: number;

  constructor(options: Partial<SmoothingOptions> = {}, resetAfterNulls = 6) {
    this.opts = resolveSmoothingOptions(options);
    this.resetAfterNulls = Math.max(1, resetAfterNulls);
  }

  reset(): void {
    this.emaState = null;
    this.smaWindow.length = 0;
    this.nullStreak = 0;
  }

  push(value: number | null): number | null {
    if (!isValid(value)) {
      this.nullStreak++;
      if (this.nullStreak >= this.resetAfterNulls) {
        this.emaState = null;
        this.smaWindow.length = 0;
      }
      return null;
    }

    this.nullStreak = 0;
    if (this.opts.method === 'none') return value;

    if (this.opts.method === 'ema') {
      this.emaState =
        this.emaState === null ? value : this.opts.alpha * value + (1 - this.opts.alpha) * this.emaState;
      return this.emaState;
    }

    this.smaWindow.push(value);
    if (this.smaWindow.length > this.opts.windowPoints) {
      this.smaWindow.shift();
    }
    const sum = this.smaWindow.reduce((acc, v) => acc + v, 0);
    return sum / this.smaWindow.length;
  }
}

/** 批次平滑一組溫度序列；長度與 null 位置與輸入完全一致。 */
export function smoothSeries(
  values: readonly (number | null)[],
  options: Partial<SmoothingOptions> = {},
): (number | null)[] {
  const smoother = new TemperatureSmoother(options);
  return values.map((v) => smoother.push(v));
}
