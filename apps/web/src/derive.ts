import { isMilestone, type Event, type MilestoneEvent, type RoastState, type Sample, type SettingEvent } from '@roastlab/protocol';
import {
  computeMetrics,
  RoRCalculator,
  suggestTurningPoint,
  TemperatureSmoother,
  type RoastMetrics,
  type SmoothingOptions,
  type TimelineEvent,
} from '@roastlab/roast-engine';

export interface ChartData {
  /** x 軸秒數：入豆後以 CHARGE 為 0，入豆前為負值；無 CHARGE 時為批次經過秒數。 */
  x: number[];
  bt: (number | null)[];
  rawBt: (number | null)[];
  btRor: (number | null)[];
}

export interface RoastView {
  chart: ChartData;
  latest: Sample | null;
  latestBt: number | null;
  latestRawBt: number | null;
  latestBtRor: number | null;
  chargeMs: number | null;
  milestones: Partial<Record<MilestoneEvent, number>>;
  metrics: RoastMetrics;
  timeline: TimelineEvent[];
  suggestedTp: { t_ms: number; value: number } | null;
}

export function deriveView(
  samples: readonly Sample[],
  events: readonly Event[],
  rorWindowMs: number,
  smoothing: Partial<SmoothingOptions> = { method: 'ema', windowS: 3 },
): RoastView {
  const timeline: TimelineEvent[] = events.map((e) => ({ event: e.event, elapsed_ms: e.elapsed_ms, value: e.value }));
  const milestones: RoastView['milestones'] = {};
  for (const e of events) if (isMilestone(e.event)) milestones[e.event] = e.elapsed_ms;
  const chargeMs = milestones.CHARGE ?? null;
  const offset = chargeMs ?? 0;

  const smoother = new TemperatureSmoother(smoothing);
  const btCalc = new RoRCalculator({ windowMs: rorWindowMs });
  const chart: ChartData = { x: [], bt: [], rawBt: [], btRor: [] };

  for (const s of samples) {
    const smoothBt = smoother.push(s.elapsed_ms, s.bt);
    chart.x.push((s.elapsed_ms - offset) / 1000);
    chart.rawBt.push(s.bt);
    chart.bt.push(smoothBt);
    // 以平滑後的 BT 進行最小平方線性迴歸，抑制 MAX31855 量化跳動
    chart.btRor.push(btCalc.push(s.elapsed_ms, smoothBt));
  }

  const btSeries = samples.map((s, i) => ({ t_ms: s.elapsed_ms, value: chart.bt[i] ?? s.bt }));
  const suggestedTp =
    chargeMs !== null && milestones.TP === undefined ? suggestTurningPoint(btSeries, chargeMs) : null;

  return {
    chart,
    latest: samples.at(-1) ?? null,
    latestBt: chart.bt.at(-1) ?? null,
    latestRawBt: samples.at(-1)?.bt ?? null,
    latestBtRor: chart.btRor.at(-1) ?? null,
    chargeMs,
    milestones,
    metrics: computeMetrics({ events: timeline, bt: btSeries }),
    timeline,
    suggestedTp,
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
  ms: number;
  active: boolean;
}

export interface PhaseProgress {
  segments: PhaseSegment[];
  totalMs: number | null;
  liveDtrPct: number | null;
}

export function phaseProgress(milestones: Partial<Record<MilestoneEvent, number>>, nowMs: number): PhaseProgress {
  const charge = milestones.CHARGE;
  if (charge === undefined) return { segments: [], totalMs: null, liveDtrPct: null };
  const end = milestones.DROP ?? nowMs;
  const dry = milestones.DRY_END;
  const fc = milestones.FC_START;
  const running = milestones.DROP === undefined;
  const segments: PhaseSegment[] = [];
  const clamp = (ms: number) => Math.max(0, ms);
  segments.push({
    key: 'drying',
    label: '乾燥',
    ms: clamp((dry ?? (fc ?? end)) - charge),
    active: running && dry === undefined && fc === undefined,
  });
  if (dry !== undefined) {
    segments.push({ key: 'maillard', label: '梅納', ms: clamp((fc ?? end) - dry), active: running && fc === undefined });
  }
  if (fc !== undefined) {
    segments.push({ key: 'development', label: '發展', ms: clamp(end - fc), active: running });
  }
  const totalMs = clamp(end - charge);
  const liveDtrPct = fc !== undefined && totalMs > 0 ? (clamp(end - fc) / totalMs) * 100 : null;
  return { segments, totalMs, liveDtrPct };
}

const MAIN_FLOW: readonly MilestoneEvent[] = ['TP', 'DRY_END', 'FC_START', 'FC_END', 'DROP'];

export function nextSuggested(state: RoastState, milestones: Partial<Record<MilestoneEvent, number>>): MilestoneEvent | null {
  if (state === 'PREHEAT') return 'CHARGE';
  if (state === 'COOLING') return 'COOL_END';
  if (state !== 'ROASTING') return null;
  let last = -1;
  MAIN_FLOW.forEach((e, i) => {
    if (milestones[e] !== undefined) last = i;
  });
  return MAIN_FLOW.slice(last + 1).find((e) => milestones[e] === undefined) ?? null;
}

export function lastSettings(events: readonly Event[]): Partial<Record<SettingEvent, number>> {
  const out: Partial<Record<SettingEvent, number>> = {};
  for (const e of events) {
    if (!isMilestone(e.event) && e.value !== null) out[e.event as SettingEvent] = e.value;
  }
  return out;
}
