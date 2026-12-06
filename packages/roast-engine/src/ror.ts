export interface TimedValue {
  t_ms: number;
  value: number | null;
}

export interface RoROptions {
  /** 線性迴歸視窗，預設 15 秒，允許 5–60 秒。 */
  windowMs: number;
  /** 視窗內至少需要的有效點數。 */
  minPoints: number;
  /** 有效點涵蓋時間至少需達視窗長度的比例，避免以少數點外推。 */
  minCoverage: number;
  /** 最新有效點距查詢時間的上限；感測器斷線時 RoR 變為 null，而不是沿用舊斜率。 */
  maxStalenessMs: number;
}

export const DEFAULT_ROR_OPTIONS: RoROptions = {
  windowMs: 15_000,
  minPoints: 3,
  minCoverage: 0.5,
  maxStalenessMs: 1_500,
};

export const ROR_WINDOW_MIN_MS = 5_000;
export const ROR_WINDOW_MAX_MS = 60_000;

export function resolveRoROptions(opts: Partial<RoROptions> = {}): RoROptions {
  const o = { ...DEFAULT_ROR_OPTIONS, ...opts };
  if (o.windowMs < ROR_WINDOW_MIN_MS || o.windowMs > ROR_WINDOW_MAX_MS) {
    throw new RangeError(`RoR 視窗需介於 ${ROR_WINDOW_MIN_MS}–${ROR_WINDOW_MAX_MS} ms，收到 ${o.windowMs}`);
  }
  return o;
}

const isValid = (v: number | null): v is number => v !== null && Number.isFinite(v);

/**
 * 以 [tEnd − window, tEnd] 內的有效點做最小平方線性迴歸，回傳 °C/min。
 * 資料不足、涵蓋不足或資料過舊時回傳 null；null 值直接略過，不補值。
 * points 需依 t_ms 遞增排序。
 */
export function rorAt(points: readonly TimedValue[], tEndMs: number, options: Partial<RoROptions> = {}): number | null {
  const o = resolveRoROptions(options);
  const tStart = tEndMs - o.windowMs;
  const inWindow = points.filter(
    (p): p is { t_ms: number; value: number } => p.t_ms >= tStart && p.t_ms <= tEndMs && isValid(p.value),
  );
  const n = inWindow.length;
  if (n < o.minPoints) return null;
  const first = inWindow[0]!.t_ms;
  const last = inWindow[n - 1]!.t_ms;
  if (last - first < o.windowMs * o.minCoverage) return null;
  if (tEndMs - last > o.maxStalenessMs) return null;

  // 以平均值置中，避免大時間值造成浮點誤差
  const meanT = inWindow.reduce((s, p) => s + p.t_ms, 0) / n;
  const meanV = inWindow.reduce((s, p) => s + p.value, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const p of inWindow) {
    const dt = p.t_ms - meanT;
    sxx += dt * dt;
    sxy += dt * (p.value - meanV);
  }
  if (sxx === 0) return null;
  return (sxy / sxx) * 60_000;
}

/** 即時計算：逐點加入，僅保留視窗所需資料。 */
export class RoRCalculator {
  private readonly points: TimedValue[] = [];
  private readonly options: RoROptions;

  constructor(options: Partial<RoROptions> = {}) {
    this.options = resolveRoROptions(options);
  }

  push(t_ms: number, value: number | null): number | null {
    const prev = this.points[this.points.length - 1];
    if (prev && t_ms < prev.t_ms) throw new RangeError(`時間倒退：${t_ms} < ${prev.t_ms}`);
    this.points.push({ t_ms, value });
    const cutoff = t_ms - this.options.windowMs;
    while (this.points.length > 0 && this.points[0]!.t_ms < cutoff) this.points.shift();
    return rorAt(this.points, t_ms, this.options);
  }
}
