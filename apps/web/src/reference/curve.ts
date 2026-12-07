import { isMilestone, type MilestoneEvent } from '@roastlab/protocol';
import { RoRCalculator, DEFAULT_ROR_OPTIONS } from '@roastlab/roast-engine';
import type { RoastRecord } from '../history/types';

/**
 * 參考曲線（純邏輯，可單元測試）。
 *
 * - 時間軸＝距參考紀錄 CHARGE 的秒數（入豆前為負值），與即時曲線的 x 軸一致。
 * - 參考紀錄沒有 CHARGE 時，以第一筆樣本為 0（alignment = 'first-sample'），介面需註明。
 * - 缺值與故障維持 null，不補值、不當 0；內插只在兩側有效點距離不超過 maxGapS 時進行。
 * - 只讀取 record，不修改原始資料。
 */

export type ReferenceAlignment = 'charge' | 'first-sample';

export interface ReferenceCurve {
  id: string;
  title: string;
  /** 取自紀錄；模擬資料介面必須標示「模擬」。 */
  simulated: boolean;
  alignment: ReferenceAlignment;
  /** 秒，遞增排序。 */
  t: number[];
  bt: (number | null)[];
  /** 參考 BT RoR（°C/min），以 roast-engine RoRCalculator 計算。 */
  ror: (number | null)[];
  /** 參考里程碑，距對齊點秒數。 */
  markers: Partial<Record<MilestoneEvent, number>>;
}

export interface BuildOptions {
  /** RoR 視窗（毫秒），預設 15 秒。 */
  rorWindowMs?: number;
}

/** 預設最大內插缺口（秒）：兩側有效點相距超過此值時不內插、回傳 null。 */
export const DEFAULT_MAX_GAP_S = 5;

export function buildReferenceCurve(record: RoastRecord, options: BuildOptions = {}): ReferenceCurve {
  // 複製後依時間排序，不動到原始陣列
  const samples = [...record.samples].sort((a, b) => a.elapsed_ms - b.elapsed_ms);
  // 與 summarize() 一致：同名事件取最後一次
  const eventMs: Partial<Record<MilestoneEvent, number>> = {};
  for (const e of record.events) if (isMilestone(e.event)) eventMs[e.event] = e.elapsed_ms;

  const chargeMs = eventMs.CHARGE;
  const alignment: ReferenceAlignment = chargeMs !== undefined ? 'charge' : 'first-sample';
  const originMs = chargeMs ?? samples[0]?.elapsed_ms ?? 0;

  const calc = new RoRCalculator({ windowMs: options.rorWindowMs ?? DEFAULT_ROR_OPTIONS.windowMs });
  const t: number[] = [];
  const bt: (number | null)[] = [];
  const ror: (number | null)[] = [];
  for (const s of samples) {
    t.push((s.elapsed_ms - originMs) / 1000);
    bt.push(s.bt);
    ror.push(calc.push(s.elapsed_ms, s.bt));
  }

  const markers: ReferenceCurve['markers'] = {};
  for (const [k, ms] of Object.entries(eventMs)) markers[k as MilestoneEvent] = (ms - originMs) / 1000;

  return { id: record.id, title: record.title, simulated: record.simulated, alignment, t, bt, ror, markers };
}

const valid = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** 第一個 t[i] >= x 的索引（二分搜尋）；全部小於 x 時回傳 t.length。 */
function lowerBound(t: readonly number[], x: number): number {
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 在任意時間點線性內插數值。
 * 回傳 null 的情況：超出參考範圍、該點附近沒有有效值、或兩側有效點相距超過 maxGapS（大缺口不跨越）。
 */
export function interpolateAt(
  t: readonly number[],
  values: readonly (number | null)[],
  x: number,
  maxGapS = DEFAULT_MAX_GAP_S,
): number | null {
  const n = t.length;
  if (n === 0 || !Number.isFinite(x) || x < t[0]! || x > t[n - 1]!) return null;
  const i = lowerBound(t, x);
  if (t[i] === x && valid(values[i])) return values[i];
  // 往前找左側最近有效點、往後找右側最近有效點，但不超過 maxGapS
  let l = i - 1;
  while (l >= 0 && !valid(values[l]) && x - t[l]! <= maxGapS) l--;
  let r = i;
  while (r < n && !valid(values[r]) && t[r]! - x <= maxGapS) r++;
  if (l < 0 || r >= n || !valid(values[l]) || !valid(values[r])) return null;
  const t0 = t[l]!;
  const t1 = t[r]!;
  if (t1 - t0 > maxGapS) return null;
  if (t1 === t0) return values[l] as number;
  const v0 = values[l] as number;
  const v1 = values[r] as number;
  return v0 + ((v1 - v0) * (x - t0)) / (t1 - t0);
}

/** 參考 BT 在 x 秒的內插值。 */
export function referenceBtAt(curve: ReferenceCurve, x: number, maxGapS = DEFAULT_MAX_GAP_S): number | null {
  return interpolateAt(curve.t, curve.bt, x, maxGapS);
}

/** 參考 RoR 在 x 秒的內插值。 */
export function referenceRorAt(curve: ReferenceCurve, x: number, maxGapS = DEFAULT_MAX_GAP_S): number | null {
  return interpolateAt(curve.t, curve.ror, x, maxGapS);
}

/** 目前 BT − 參考 BT（°C）；任一為 null 時回傳 null。正值＝比參考熱。 */
export function deltaToReference(
  currentBt: number | null,
  curve: ReferenceCurve,
  x: number,
  maxGapS = DEFAULT_MAX_GAP_S,
): number | null {
  if (!valid(currentBt)) return null;
  const ref = referenceBtAt(curve, x, maxGapS);
  return ref === null ? null : currentBt - ref;
}

/** 倒數用的里程碑（不含 CHARGE 與 COOL_END）。 */
const COUNTDOWN_EVENTS: readonly MilestoneEvent[] = ['TP', 'DRY_END', 'FC_START', 'FC_END', 'SC_START', 'SC_END', 'DROP'];

export interface NextMilestone {
  event: MilestoneEvent;
  /** 參考中該里程碑的時間（秒）。 */
  atS: number;
  /** 距離現在還有幾秒（> 0）。 */
  inS: number;
}

/** 參考中 x 秒之後的下一個里程碑；沒有時回傳 null。 */
export function nextReferenceMilestone(curve: ReferenceCurve, x: number): NextMilestone | null {
  let best: NextMilestone | null = null;
  for (const ev of COUNTDOWN_EVENTS) {
    const at = curve.markers[ev];
    if (at === undefined || at <= x) continue;
    if (!best || at < best.atS) best = { event: ev, atS: at, inS: at - x };
  }
  return best;
}

export type ReadoutStatus = 'ok' | 'waiting-charge' | 'dropped' | 'no-value';

export interface ReferenceReadout {
  status: ReadoutStatus;
  /** 目前 BT − 參考 BT；無法比較時為 null。 */
  delta: number | null;
  next: NextMilestone | null;
}

/**
 * 讀數區用：本批次需已入豆才比較（兩者都以 CHARGE 對齊）；本批次已下豆後不再比較。
 * no-value：目前 BT 缺值／故障、或超出參考範圍、或參考在此處缺值。
 */
export function referenceReadout(
  curve: ReferenceCurve,
  live: { currentBt: number | null; chargeMs: number | null; nowMs: number; dropMs: number | null },
): ReferenceReadout {
  if (live.chargeMs === null) return { status: 'waiting-charge', delta: null, next: null };
  if (live.dropMs !== null) return { status: 'dropped', delta: null, next: null };
  const x = (live.nowMs - live.chargeMs) / 1000;
  const delta = deltaToReference(live.currentBt, curve, x);
  return { status: delta === null ? 'no-value' : 'ok', delta, next: nextReferenceMilestone(curve, x) };
}
