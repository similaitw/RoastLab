import { isMilestone, type EventName, type MilestoneEvent, type RoastState } from '@roastlab/protocol';

export interface TimelineEvent {
  event: EventName;
  elapsed_ms: number;
  value: number | null;
}

export interface RoastTimeline {
  state: RoastState;
  events: TimelineEvent[];
}

export type Transition = { ok: true; timeline: RoastTimeline } | { ok: false; reason: string };

export const initialTimeline = (): RoastTimeline => ({ state: 'IDLE', events: [] });

/** 里程碑的時間先後順序；已存在者之間的時間必須符合此順序。 */
const MILESTONE_ORDER: readonly MilestoneEvent[] = [
  'CHARGE',
  'TP',
  'DRY_END',
  'FC_START',
  'FC_END',
  'SC_START',
  'SC_END',
  'DROP',
  'COOL_END',
];

const PREREQUISITE: Partial<Record<MilestoneEvent, MilestoneEvent>> = {
  TP: 'CHARGE',
  DRY_END: 'CHARGE',
  FC_START: 'CHARGE',
  FC_END: 'FC_START',
  SC_START: 'FC_START',
  SC_END: 'SC_START',
  DROP: 'CHARGE',
  COOL_END: 'DROP',
};

const ALLOWED_STATE: Record<MilestoneEvent, RoastState> = {
  CHARGE: 'PREHEAT',
  TP: 'ROASTING',
  DRY_END: 'ROASTING',
  FC_START: 'ROASTING',
  FC_END: 'ROASTING',
  SC_START: 'ROASTING',
  SC_END: 'ROASTING',
  DROP: 'ROASTING',
  COOL_END: 'COOLING',
};

const NEXT_STATE: Partial<Record<MilestoneEvent, RoastState>> = {
  CHARGE: 'ROASTING',
  DROP: 'COOLING',
  COOL_END: 'DONE',
};

const SETTING_STATES: readonly RoastState[] = ['PREHEAT', 'ROASTING', 'COOLING'];

export function findEvent(timeline: Pick<RoastTimeline, 'events'>, name: MilestoneEvent): TimelineEvent | undefined {
  return timeline.events.find((e) => e.event === name);
}

/** 開始監測（待機 → 預熱監測）。 */
export function startMonitor(timeline: RoastTimeline): Transition {
  if (timeline.state !== 'IDLE') return { ok: false, reason: `目前狀態 ${timeline.state} 不可開始監測` };
  return { ok: true, timeline: { ...timeline, state: 'PREHEAT' } };
}

/**
 * 套用一筆事件；不合法時回傳原因，不修改輸入。
 * 狀態：待機 IDLE → 預熱監測 PREHEAT →（CHARGE）烘焙 ROASTING →（DROP 下豆）冷卻 COOLING →（COOL_END）完成 DONE。
 */
export function applyEvent(timeline: RoastTimeline, ev: TimelineEvent): Transition {
  if (!Number.isInteger(ev.elapsed_ms) || ev.elapsed_ms < 0) return { ok: false, reason: `無效時間 ${ev.elapsed_ms}` };

  if (!isMilestone(ev.event)) {
    if (!SETTING_STATES.includes(timeline.state)) return { ok: false, reason: `${timeline.state} 狀態不可紀錄 ${ev.event}` };
    if (ev.value === null || !Number.isFinite(ev.value)) return { ok: false, reason: `${ev.event} 需要數值` };
    return { ok: true, timeline: { ...timeline, events: [...timeline.events, ev] } };
  }

  const name = ev.event;
  if (ev.value !== null) return { ok: false, reason: `${name} 不帶數值` };
  if (timeline.state !== ALLOWED_STATE[name]) {
    return { ok: false, reason: `${name} 僅能在 ${ALLOWED_STATE[name]} 狀態標記，目前為 ${timeline.state}` };
  }
  if (findEvent(timeline, name)) return { ok: false, reason: `${name} 已標記；修正請建立衍生版本` };
  const pre = PREREQUISITE[name];
  if (pre && !findEvent(timeline, pre)) return { ok: false, reason: `${name} 需先有 ${pre}` };

  const idx = MILESTONE_ORDER.indexOf(name);
  for (const other of timeline.events) {
    if (!isMilestone(other.event)) continue;
    const otherIdx = MILESTONE_ORDER.indexOf(other.event);
    if (otherIdx < idx && other.elapsed_ms > ev.elapsed_ms) return { ok: false, reason: `${name} 時間早於 ${other.event}` };
    if (otherIdx > idx && other.elapsed_ms < ev.elapsed_ms) return { ok: false, reason: `${name} 時間晚於 ${other.event}` };
  }

  return { ok: true, timeline: { state: NEXT_STATE[name] ?? timeline.state, events: [...timeline.events, ev] } };
}

/** 依時間重放事件列，用於驗證編輯後的衍生版本。同時間者依原順序。 */
export function replay(events: readonly TimelineEvent[]): Transition {
  const started = startMonitor(initialTimeline());
  if (!started.ok) return started;
  let t = started.timeline;
  const sorted = [...events].sort((a, b) => a.elapsed_ms - b.elapsed_ms);
  for (const ev of sorted) {
    const r = applyEvent(t, ev);
    if (!r.ok) return r;
    t = r.timeline;
  }
  return { ok: true, timeline: t };
}
