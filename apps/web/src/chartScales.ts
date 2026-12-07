/**
 * 圖表刻度範圍（純函式，可單元測試）。
 * 目的：資料為空、全為缺值或只有一點時，座標軸仍要有合理刻度，不能整個消失。
 * 注意：這只影響顯示範圍，不修改任何資料；缺值仍保持 null（不轉為零）。
 */

/** 尚無資料時的預設時間範圍（秒）。 */
export const EMPTY_X_RANGE: [number, number] = [0, 300];
/** 尚無資料時的預設溫度範圍（°C）。 */
export const EMPTY_TEMP_RANGE: [number, number] = [50, 250];
/** 溫度軸最小跨度，避免平坦曲線被放大成雜訊。 */
export const MIN_TEMP_SPAN = 20;
/** 時間軸最小跨度（秒）。 */
export const MIN_X_SPAN = 60;

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

export function xRange(min: number | null | undefined, max: number | null | undefined): [number, number] {
  if (!finite(min) || !finite(max)) return [...EMPTY_X_RANGE];
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return [lo, Math.max(hi, lo + MIN_X_SPAN)];
}

export function tempRange(min: number | null | undefined, max: number | null | undefined): [number, number] {
  if (!finite(min) || !finite(max)) return [...EMPTY_TEMP_RANGE];
  let lo = Math.min(min, max);
  let hi = Math.max(min, max);
  if (hi - lo < MIN_TEMP_SPAN) {
    const mid = (lo + hi) / 2;
    lo = mid - MIN_TEMP_SPAN / 2;
    hi = mid + MIN_TEMP_SPAN / 2;
  }
  const pad = (hi - lo) * 0.05;
  return [Math.floor((lo - pad) / 5) * 5, Math.ceil((hi + pad) / 5) * 5];
}

/** 目前刻度是否可用；不可用時即使使用者放大過也要重設。 */
export function scaleUsable(min: number | null | undefined, max: number | null | undefined): boolean {
  return finite(min) && finite(max) && max > min;
}

/**
 * 把額外範圍（例如參考曲線）併入資料的 min/max；兩者皆無時回傳 null，交給 xRange／tempRange 處理預設值。
 */
export function mergeExtent(
  min: number | null | undefined,
  max: number | null | undefined,
  extra: readonly [number, number] | null | undefined,
): [number | null, number | null] {
  const has = finite(min) && finite(max);
  if (!extra) return has ? [min, max] : [null, null];
  if (!has) return [extra[0], extra[1]];
  return [Math.min(min, extra[0]), Math.max(max, extra[1])];
}
