import { CHANNELS, isMilestone, type Channel, type SensorFault } from '@roastlab/protocol';
import {
  applyEvent,
  computeMetrics,
  initialTimeline,
  RoRCalculator,
  startMonitor,
  type RoastMetrics,
  type RoastTimeline,
  type TimelineEvent,
} from '@roastlab/roast-engine';
import { split, type StreamData } from './ingest';

export interface EventLine {
  seq: number;
  event: string;
  elapsed_ms: number;
  value: number | null;
  source: string;
  accepted: boolean;
  reason?: string;
}

export interface StreamReport {
  boot_id: string;
  session_id: string;
  samples: number;
  gaps: Array<[number, number]>;
  missingSeqCount: number;
  interval: { mean_ms: number | null; max_ms: number | null };
  nullCounts: Record<Channel, number>;
  faultCounts: Record<Channel, Partial<Record<SensorFault, number>>>;
  events: EventLine[];
  metrics: RoastMetrics;
  ror: { window_ms: number; bt_max: number | null; bt_at_drop: number | null };
  finalState: RoastTimeline['state'];
}

/** 每筆樣本的 BT/ET RoR（即時算法，與 Web 介面相同）。 */
export function rorSeries(samples: StreamData['records'], windowMs: number): Map<number, { bt: number | null; et: number | null }> {
  const bt = new RoRCalculator({ windowMs });
  const et = new RoRCalculator({ windowMs });
  const out = new Map<number, { bt: number | null; et: number | null }>();
  for (const s of samples) {
    if (s.type !== 'sample') continue;
    out.set(s.seq, { bt: bt.push(s.elapsed_ms, s.bt), et: et.push(s.elapsed_ms, s.et) });
  }
  return out;
}

export function analyzeStream(stream: StreamData, gaps: Array<[number, number]>, windowMs: number): StreamReport {
  const { samples, events } = split(stream);

  const nullCounts: Record<Channel, number> = { bt: 0, et: 0, xt: 0 };
  const faultCounts: StreamReport['faultCounts'] = { bt: {}, et: {}, xt: {} };
  for (const s of samples) {
    for (const ch of CHANNELS) {
      if (s[ch] === null) nullCounts[ch]++;
      const f = s.faults?.[ch];
      if (f) faultCounts[ch][f] = (faultCounts[ch][f] ?? 0) + 1;
    }
  }

  let sumDt = 0;
  let maxDt: number | null = null;
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i]!.elapsed_ms - samples[i - 1]!.elapsed_ms;
    sumDt += d;
    maxDt = maxDt === null ? d : Math.max(maxDt, d);
  }

  // 依序號重播事件；不合法的事件列出原因，不計入指標
  const started = startMonitor(initialTimeline());
  let timeline = started.ok ? started.timeline : initialTimeline();
  const lines: EventLine[] = [];
  for (const e of events) {
    const ev: TimelineEvent = { event: e.event, elapsed_ms: e.elapsed_ms, value: e.value };
    const r = applyEvent(timeline, ev);
    const base = { seq: e.seq, event: e.event, elapsed_ms: e.elapsed_ms, value: e.value, source: e.source };
    if (r.ok) {
      timeline = r.timeline;
      lines.push({ ...base, accepted: true });
    } else {
      lines.push({ ...base, accepted: false, reason: r.reason });
    }
  }

  const btSeries = samples.map((s) => ({ t_ms: s.elapsed_ms, value: s.bt }));
  const metrics = computeMetrics({ events: timeline.events, bt: btSeries });

  const at = (name: string) => timeline.events.find((e) => isMilestone(e.event) && e.event === name)?.elapsed_ms;
  const from = at('TP') ?? at('CHARGE');
  const drop = at('DROP');
  const ror = rorSeries(stream.records, windowMs);
  let btMax: number | null = null;
  let btAtDrop: number | null = null;
  for (const s of samples) {
    const v = ror.get(s.seq)?.bt ?? null;
    if (v === null) continue;
    // 最大 RoR 自回溫點（無則入豆）起算，排除入豆瞬間探棒驟降
    if (from !== undefined && s.elapsed_ms >= from && (drop === undefined || s.elapsed_ms <= drop)) {
      btMax = btMax === null ? v : Math.max(btMax, v);
    }
    if (drop !== undefined && s.elapsed_ms <= drop) btAtDrop = v;
  }

  return {
    boot_id: stream.boot_id,
    session_id: stream.session_id,
    samples: samples.length,
    gaps,
    missingSeqCount: gaps.reduce((n, [a, b]) => n + (b - a + 1), 0),
    interval: { mean_ms: samples.length > 1 ? sumDt / (samples.length - 1) : null, max_ms: maxDt },
    nullCounts,
    faultCounts,
    events: lines,
    metrics,
    ror: { window_ms: windowMs, bt_max: btMax, bt_at_drop: btAtDrop },
    finalState: timeline.state,
  };
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '未知';
  const total = Math.round(ms / 1000);
  const a = Math.abs(total);
  return `${total < 0 ? '-' : ''}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
}

const fmt = (x: number | null, digits: number, unit: string): string => (x === null ? '未知' : `${x.toFixed(digits)}${unit}`);

export function formatReport(r: StreamReport, sourceLabel: string): string {
  const charge = r.events.find((e) => e.accepted && e.event === 'CHARGE')?.elapsed_ms;
  const out: string[] = [];
  out.push(`批次 ${r.session_id}（boot ${r.boot_id}）`);
  out.push(`資料來源：${sourceLabel}`);
  out.push(
    `樣本：${r.samples} 筆；缺漏序號：${r.missingSeqCount}；平均間隔 ${fmt(r.interval.mean_ms, 0, ' ms')}；最大間隔 ${fmt(r.interval.max_ms, 0, ' ms')}`,
  );
  for (const ch of CHANNELS) {
    if (r.nullCounts[ch] === 0) continue;
    const faults = Object.entries(r.faultCounts[ch]).map(([k, v]) => `${k}×${v}`).join(', ');
    out.push(`  ${ch.toUpperCase()} 無效值 ${r.nullCounts[ch]} 筆${faults ? `（${faults}）` : ''}`);
  }
  out.push('事件（相對入豆）：');
  if (r.events.length === 0) out.push('  （無）');
  for (const e of r.events) {
    const rel = charge !== undefined ? formatDuration(e.elapsed_ms - charge) : '未知';
    const val = e.value === null ? '' : ` = ${e.value}`;
    out.push(`  ${(e.event + val).padEnd(12)} ${rel.padStart(6)}  [${e.source}]${e.accepted ? '' : ` ✗ 未採用：${e.reason}`}`);
  }
  const m = r.metrics;
  out.push('階段：');
  out.push(`  總時間 ${formatDuration(m.totalMs)}｜乾燥 ${formatDuration(m.dryingMs)}｜梅納 ${formatDuration(m.maillardMs)}｜發展 ${formatDuration(m.developmentMs)}`);
  out.push(`  DTR ${fmt(m.dtrPct, 1, '%')}`);
  out.push(`RoR（${r.ror.window_ms / 1000} 秒視窗）：BT 最大 ${fmt(r.ror.bt_max, 1, ' °C/min')}；下豆時 ${fmt(r.ror.bt_at_drop, 1, ' °C/min')}`);
  out.push(`最終狀態：${r.finalState}`);
  return out.join('\n');
}
