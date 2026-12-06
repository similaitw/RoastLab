import { isMilestone, type Event, type MilestoneEvent, type RoastState, type Sample, type SettingEvent, type Status } from '@roastlab/protocol';
import { computeMetrics, RoRCalculator, type RoastMetrics, type TimelineEvent } from '@roastlab/roast-engine';
import type { LcdInput } from '@roastlab/lcd';

export interface ChartData {
  /** x 軸秒數：入豆後以 CHARGE 為 0，入豆前為負值；無 CHARGE 時為批次經過秒數。 */
  x: number[];
  bt: (number | null)[];
  et: (number | null)[];
  xt: (number | null)[];
  btRor: (number | null)[];
  etRor: (number | null)[];
}

export interface RoastView {
  chart: ChartData;
  latest: Sample | null;
  latestBtRor: number | null;
  latestEtRor: number | null;
  chargeMs: number | null;
  milestones: Partial<Record<MilestoneEvent, number>>;
  metrics: RoastMetrics;
  timeline: TimelineEvent[];
}

export function deriveView(samples: readonly Sample[], events: readonly Event[], rorWindowMs: number): RoastView {
  const timeline: TimelineEvent[] = events.map((e) => ({ event: e.event, elapsed_ms: e.elapsed_ms, value: e.value }));
  const milestones: RoastView['milestones'] = {};
  for (const e of events) if (isMilestone(e.event)) milestones[e.event] = e.elapsed_ms;
  const chargeMs = milestones.CHARGE ?? null;
  const offset = chargeMs ?? 0;

  const btCalc = new RoRCalculator({ windowMs: rorWindowMs });
  const etCalc = new RoRCalculator({ windowMs: rorWindowMs });
  const chart: ChartData = { x: [], bt: [], et: [], xt: [], btRor: [], etRor: [] };
  for (const s of samples) {
    chart.x.push((s.elapsed_ms - offset) / 1000);
    chart.bt.push(s.bt);
    chart.et.push(s.et);
    chart.xt.push(s.xt);
    // 入豆瞬間 RoR 的大幅負值是真實現象，照實顯示
    chart.btRor.push(btCalc.push(s.elapsed_ms, s.bt));
    chart.etRor.push(etCalc.push(s.elapsed_ms, s.et));
  }

  const bt = samples.map((s) => ({ t_ms: s.elapsed_ms, value: s.bt }));
  return {
    chart,
    latest: samples.at(-1) ?? null,
    latestBtRor: chart.btRor.at(-1) ?? null,
    latestEtRor: chart.etRor.at(-1) ?? null,
    chargeMs,
    milestones,
    metrics: computeMetrics({ events: timeline, bt }),
    timeline,
  };
}

export function lcdInput(
  view: RoastView,
  status: Status | null,
  clockS: number,
  connected: boolean,
  enabled: { et: boolean; xt: boolean } = { et: true, xt: true },
): LcdInput {
  const s = view.latest;
  return {
    state: status?.state ?? 'IDLE',
    bt: s?.bt ?? null,
    et: s?.et ?? null,
    xt: s?.xt ?? null,
    faults: s?.faults ?? status?.faults,
    btRor: view.latestBtRor,
    elapsedMs: s?.elapsed_ms ?? 0,
    chargeMs: view.chargeMs,
    dryEndMs: view.milestones.DRY_END ?? null,
    fcStartMs: view.milestones.FC_START ?? null,
    dropMs: view.milestones.DROP ?? null,
    // 預覽只知道本機這一個 Wi‑Fi 客戶端
    wifiClients: connected ? 1 : 0,
    usb: false,
    // 尚未收到第一筆 status 前不顯示 SD 警示；收到後依裝置回報
    storageOk: status?.storage.ok ?? true,
    clockS,
    enabled,
  };
}

export function formatClock(ms: number | null): string {
  if (ms === null) return '--:--';
  const sign = ms < 0 ? '-' : '';
  const s = Math.floor(Math.abs(ms) / 1000);
  return `${sign}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export type PhaseKey = 'drying' | 'maillard' | 'development';

export interface PhaseSegment {
  key: PhaseKey;
  label: string;
  /** 階段長度（毫秒）；進行中者算到目前。 */
  ms: number;
  active: boolean;
}

export interface PhaseProgress {
  segments: PhaseSegment[];
  /** 入豆至今（或至下豆）的總毫秒；未入豆為 null。 */
  totalMs: number | null;
  /** 目前 DTR（%）：發展中以目前時間計算；未到一爆為 null。 */
  liveDtrPct: number | null;
}

/**
 * 階段進度條：只依已標記事件與目前時間計算，缺事件的階段不出現，不推估未來時間。
 */
export function phaseProgress(milestones: Partial<Record<MilestoneEvent, number>>, nowMs: number): PhaseProgress {
  const charge = milestones.CHARGE;
  if (charge === undefined) return { segments: [], totalMs: null, liveDtrPct: null };
  const end = milestones.DROP ?? nowMs;
  const dry = milestones.DRY_END;
  const fc = milestones.FC_START;
  const running = milestones.DROP === undefined;
  const segments: PhaseSegment[] = [];
  const clamp = (ms: number) => Math.max(0, ms);
  segments.push({ key: 'drying', label: '乾燥', ms: clamp((dry ?? (fc ?? end)) - charge), active: running && dry === undefined && fc === undefined });
  if (dry !== undefined) segments.push({ key: 'maillard', label: '梅納', ms: clamp((fc ?? end) - dry), active: running && fc === undefined });
  if (fc !== undefined) segments.push({ key: 'development', label: '發展', ms: clamp(end - fc), active: running });
  const totalMs = clamp(end - charge);
  const liveDtrPct = fc !== undefined && totalMs > 0 ? (clamp(end - fc) / totalMs) * 100 : null;
  return { segments, totalMs, liveDtrPct };
}

/** 主要流程的下一個建議事件（僅作按鈕提示，可依實際狀況跳過）。 */
const MAIN_FLOW: readonly MilestoneEvent[] = ['TP', 'DRY_END', 'FC_START', 'FC_END', 'DROP'];

export function nextSuggested(state: RoastState, milestones: Partial<Record<MilestoneEvent, number>>): MilestoneEvent | null {
  if (state === 'PREHEAT') return 'CHARGE';
  if (state === 'COOLING') return 'COOL_END';
  if (state !== 'ROASTING') return null;
  // 已標記較後面的事件時，不再建議前面漏掉的事件
  let last = -1;
  MAIN_FLOW.forEach((e, i) => {
    if (milestones[e] !== undefined) last = i;
  });
  return MAIN_FLOW.slice(last + 1).find((e) => milestones[e] === undefined) ?? null;
}

/** 各設定事件（火力、風門、轉速）最後一次的數值。 */
export function lastSettings(events: readonly Event[]): Partial<Record<SettingEvent, number>> {
  const out: Partial<Record<SettingEvent, number>> = {};
  for (const e of events) {
    if (!isMilestone(e.event) && e.value !== null) out[e.event as SettingEvent] = e.value;
  }
  return out;
}
