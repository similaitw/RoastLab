/**
 * RoR（Rate of Rise）：以時間視窗內的線性迴歸斜率估算，單位 °C/min。
 * 缺樣（null）直接略過，不補值、不當作 0；有效點不足時回傳 null。
 */

export const ROR_WINDOW_DEFAULT_S = 15;
export const ROR_WINDOW_MIN_S = 5;
export const ROR_WINDOW_MAX_S = 60;

export interface TimedValue {
  elapsed_ms: number;
  value: number | null;
}

export interface RorOptions {
  windowS?: number;
  /** 視窗內有效點時間跨度至少需達視窗長度的比例，避免短跨度放大雜訊。預設 0.5。 */
  minCoverage?: number;
  /** 最少有效點數，預設 3。 */
  minPoints?: number;
}

export function assertWindow(windowS: number): void {
  if (!Number.isFinite(windowS) || windowS < ROR_WINDOW_MIN_S || windowS > ROR_WINDOW_MAX_S) {
    throw new RangeError(`RoR 視窗須介於 ${ROR_WINDOW_MIN_S}～${ROR_WINDOW_MAX_S} 秒，收到 ${windowS}`);
  }
}

/** 最小平方法斜率（每毫秒）；點數不足或時間無變化時回傳 null。 */
export function linearSlope(points: ReadonlyArray<{ x: number; y: number }>): number | null {
  const n = points.length;
  if (n < 2) return null;
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    const dx = p.x - mx;
    num += dx * (p.y - my);
    den += dx * dx;
  }
  return den === 0 ? null : num / den;
}

/**
 * 計算每一點的 RoR。輸入須依 elapsed_ms 遞增排序。
 * 視窗為 (t - window, t]，僅使用目前及過去資料（即時顯示可用）。
 */
export function computeRor(series: ReadonlyArray<TimedValue>, opts: RorOptions = {}): Array<number | null> {
  const windowS = opts.windowS ?? ROR_WINDOW_DEFAULT_S;
  assertWindow(windowS);
  const windowMs = windowS * 1000;
  const minCoverage = opts.minCoverage ?? 0.5;
  const minPoints = Math.max(2, opts.minPoints ?? 3);

  const out: Array<number | null> = [];
  let start = 0;
  for (let i = 0; i < series.length; i++) {
    const cur = series[i]!;
    const t = cur.elapsed_ms;
    while (start < i && series[start]!.elapsed_ms <= t - windowMs) start++;
    if (cur.value === null) {
      out.push(null);
      continue;
    }
    const pts: Array<{ x: number; y: number }> = [];
    for (let j = start; j <= i; j++) {
      const s = series[j]!;
      if (s.value !== null) pts.push({ x: s.elapsed_ms, y: s.value });
    }
    if (pts.length < minPoints || pts[pts.length - 1]!.x - pts[0]!.x < windowMs * minCoverage) {
      out.push(null);
      continue;
    }
    const slope = linearSlope(pts);
    out.push(slope === null ? null : slope * 60_000);
  }
  return out;
}
