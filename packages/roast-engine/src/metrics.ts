import type { RoastEventName } from '../../protocol/src/types.ts';
import type { TimedValue } from './ror.ts';

/**
 * 階段時間與 DTR。缺少所需事件時結果為 null（未知），不捏造。
 * 乾燥：CHARGE→DRY_END；梅納：DRY_END→FC_START；發展：FC_START→DROP。
 * DTR = 發展時間 / 總烘焙時間（CHARGE→DROP）。
 */
export interface PhaseMetrics {
  total_ms: number | null;
  drying_ms: number | null;
  maillard_ms: number | null;
  development_ms: number | null;
  /** 0～1；null 表示未知。 */
  dtr: number | null;
  tp_ms_after_charge: number | null;
}

type EventTimes = Partial<Record<RoastEventName, number>>;

function span(events: EventTimes, from: RoastEventName, to: RoastEventName): number | null {
  const a = events[from];
  const b = events[to];
  if (a === undefined || b === undefined || b < a) return null;
  return b - a;
}

export function phaseMetrics(events: EventTimes): PhaseMetrics {
  const total = span(events, 'CHARGE', 'DROP');
  const development = span(events, 'FC_START', 'DROP');
  return {
    total_ms: total,
    drying_ms: span(events, 'CHARGE', 'DRY_END'),
    maillard_ms: span(events, 'DRY_END', 'FC_START'),
    development_ms: development,
    dtr: total !== null && development !== null && total > 0 ? development / total : null,
    tp_ms_after_charge: span(events, 'CHARGE', 'TP'),
  };
}

/**
 * 回溫點（TP）輔助偵測：CHARGE 後 BT 最低點，且其後已回升至少 riseC 才確認。
 * 僅為建議，須由使用者確認或修正。資料不足回傳 null。
 */
export function suggestTurningPoint(
  bt: ReadonlyArray<TimedValue>,
  chargeMs: number,
  riseC = 1.0,
): { elapsed_ms: number; bt: number } | null {
  let min: { elapsed_ms: number; bt: number } | null = null;
  for (const s of bt) {
    if (s.elapsed_ms < chargeMs || s.value === null) continue;
    if (min === null || s.value < min.bt) {
      min = { elapsed_ms: s.elapsed_ms, bt: s.value };
    } else if (s.value - min.bt >= riseC) {
      return min;
    }
  }
  return null;
}
