import type { RoastEventName } from '../../protocol/src/types.ts';

/**
 * 烘焙狀態機（僅監測，不控制加熱）。
 * idle 待機 → preheat 預熱監測 → roasting 入豆後烘焙 → cooling 下豆後冷卻 → done 完成。
 * 「下豆」以 DROP 事件表示轉換點，不另設停留狀態（待與使用者確認）。
 */

export type RoastState = 'idle' | 'preheat' | 'roasting' | 'cooling' | 'done';

export interface RoastProgress {
  state: RoastState;
  /** 已發生的事件及其 elapsed_ms。 */
  events: Partial<Record<RoastEventName, number>>;
}

export type Transition =
  | { ok: true; progress: RoastProgress }
  | { ok: false; reason: string };

export function initialProgress(state: RoastState = 'idle'): RoastProgress {
  return { state, events: {} };
}

/** 開始預熱監測（非事件，屬操作）。 */
export function startPreheat(p: RoastProgress): Transition {
  if (p.state !== 'idle') return { ok: false, reason: `目前狀態 ${p.state} 不可開始預熱` };
  return { ok: true, progress: { ...p, state: 'preheat' } };
}

/** 事件的前置需求：必須先發生的事件。 */
const REQUIRES: Partial<Record<RoastEventName, RoastEventName>> = {
  FC_END: 'FC_START',
  SC_START: 'FC_START',
  SC_END: 'SC_START',
};

const IN_ROAST: ReadonlySet<RoastEventName> = new Set(['TP', 'DRY_END', 'FC_START', 'FC_END', 'SC_START', 'SC_END']);

export function applyEvent(p: RoastProgress, event: RoastEventName, elapsed_ms: number): Transition {
  if (p.events[event] !== undefined) {
    return { ok: false, reason: `${event} 已記錄；修正請建立衍生版本` };
  }
  const last = Math.max(-1, ...Object.values(p.events));
  if (elapsed_ms < last) return { ok: false, reason: `${event} 時間早於先前事件` };

  const req = REQUIRES[event];
  if (req && p.events[req] === undefined) return { ok: false, reason: `${event} 需先有 ${req}` };

  const withEvent = (state: RoastState): Transition => ({
    ok: true,
    progress: { state, events: { ...p.events, [event]: elapsed_ms } },
  });

  if (event === 'CHARGE') {
    if (p.state !== 'idle' && p.state !== 'preheat') return { ok: false, reason: `狀態 ${p.state} 不可入豆` };
    return withEvent('roasting');
  }
  if (event === 'DROP') {
    if (p.state !== 'roasting') return { ok: false, reason: `狀態 ${p.state} 不可下豆` };
    return withEvent('cooling');
  }
  if (event === 'COOL_END') {
    if (p.state !== 'cooling') return { ok: false, reason: `狀態 ${p.state} 不可結束冷卻` };
    return withEvent('done');
  }
  if (IN_ROAST.has(event)) {
    if (p.state !== 'roasting') return { ok: false, reason: `${event} 只能在烘焙中記錄` };
    return withEvent('roasting');
  }
  return { ok: false, reason: `未處理事件 ${event}` };
}
