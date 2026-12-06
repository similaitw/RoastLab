import { isMilestone, type MilestoneEvent } from '@roastlab/protocol';
import type { TimelineEvent } from './state-machine';
import type { TimedValue } from './ror';

export interface MetricsInput {
  events: readonly TimelineEvent[];
  /** BT 序列，依時間遞增。 */
  bt?: readonly TimedValue[];
  greenWeightG?: number | null;
  roastedWeightG?: number | null;
}

/** 缺資料的欄位為 null（未知），不捏造數值。事件時間皆相對 CHARGE。 */
export interface RoastMetrics {
  totalMs: number | null;
  dryingMs: number | null;
  maillardMs: number | null;
  developmentMs: number | null;
  /** 發展時間比（%）＝發展時間 ÷ 總時間。 */
  dtrPct: number | null;
  eventTimes: Partial<Record<MilestoneEvent, number>>;
  eventBt: Partial<Record<MilestoneEvent, number | null>>;
  weightLossPct: number | null;
}

const at = (events: readonly TimelineEvent[], name: MilestoneEvent) =>
  events.find((e) => e.event === name)?.elapsed_ms ?? null;

const diff = (a: number | null, b: number | null) => (a === null || b === null ? null : b - a);

/** 取 t_ms ± toleranceMs 內最近的有效值；找不到為 null。 */
export function valueNear(series: readonly TimedValue[], t_ms: number, toleranceMs = 1_000): number | null {
  let best: TimedValue | null = null;
  for (const p of series) {
    if (p.value === null || !Number.isFinite(p.value)) continue;
    const d = Math.abs(p.t_ms - t_ms);
    if (d > toleranceMs) continue;
    if (!best || d < Math.abs(best.t_ms - t_ms)) best = p;
  }
  return best?.value ?? null;
}

export function computeMetrics(input: MetricsInput): RoastMetrics {
  const { events, bt = [] } = input;
  const charge = at(events, 'CHARGE');
  const dryEnd = at(events, 'DRY_END');
  const fcStart = at(events, 'FC_START');
  const drop = at(events, 'DROP');

  const totalMs = diff(charge, drop);
  const developmentMs = diff(fcStart, drop);
  const dtrPct = totalMs !== null && developmentMs !== null && totalMs > 0 ? (developmentMs / totalMs) * 100 : null;

  const eventTimes: RoastMetrics['eventTimes'] = {};
  const eventBt: RoastMetrics['eventBt'] = {};
  if (charge !== null) {
    for (const e of events) {
      if (!isMilestone(e.event)) continue;
      eventTimes[e.event] = e.elapsed_ms - charge;
      eventBt[e.event] = valueNear(bt, e.elapsed_ms);
    }
  }

  const g = input.greenWeightG ?? null;
  const r = input.roastedWeightG ?? null;
  const weightLossPct = g !== null && r !== null && g > 0 && r >= 0 && r <= g ? ((g - r) / g) * 100 : null;

  return {
    totalMs,
    dryingMs: diff(charge, dryEnd),
    maillardMs: diff(dryEnd, fcStart),
    developmentMs,
    dtrPct,
    eventTimes,
    eventBt,
    weightLossPct,
  };
}

/** 比較時的對齊偏移：回傳錨點事件時間；缺少時為 null，表示該批次無法以此錨點對齊。 */
export function alignmentOffset(events: readonly TimelineEvent[], anchor: MilestoneEvent): number | null {
  return at(events, anchor);
}

export interface TurningPointOptions {
  /** 自最低點回升多少 °C 才確認。 */
  riseC: number;
  /** 需連續幾個有效點都高於門檻。 */
  confirmCount: number;
}

/**
 * 回溫點（TP）建議：CHARGE 後 BT 最低點，且之後確實回升。
 * 僅為輔助建議，正式 TP 仍由使用者確認或修正。
 */
export function suggestTurningPoint(
  bt: readonly TimedValue[],
  chargeMs: number,
  options: Partial<TurningPointOptions> = {},
): { t_ms: number; value: number } | null {
  const { riseC = 1, confirmCount = 3 } = options;
  let min: { t_ms: number; value: number } | null = null;
  let above = 0;
  for (const p of bt) {
    if (p.t_ms < chargeMs || p.value === null || !Number.isFinite(p.value)) continue;
    if (!min || p.value < min.value) {
      min = { t_ms: p.t_ms, value: p.value };
      above = 0;
      continue;
    }
    above = p.value >= min.value + riseC ? above + 1 : 0;
    if (above >= confirmCount) return min;
  }
  return null;
}
