import { CHANNELS, type Channel, type FaultCode, type RoastEventName } from '../../../packages/protocol/src/index.ts';
import {
  applyEvent,
  computeRor,
  initialProgress,
  phaseMetrics,
  startPreheat,
  type PhaseMetrics,
  type RoastProgress,
} from '../../../packages/roast-engine/src/index.ts';
import { splitStream, type IngestResult } from './ingest.ts';

export interface StreamReport {
  session_id: string;
  boot_id: string;
  samples: number;
  events: Array<{ seq: number; event: RoastEventName; elapsed_ms: number; source: string; accepted: boolean; reason?: string }>;
  gaps: Array<[number, number]>;
  missingSeqCount: number;
  interval: { mean_ms: number | null; max_ms: number | null };
  nullCounts: Record<Channel, number>;
  faultCounts: Record<Channel, Partial<Record<FaultCode, number>>>;
  phases: PhaseMetrics;
  ror: {
    window_s: number;
    bt_max: number | null;
    bt_at_drop: number | null;
  };
  finalState: RoastProgress['state'];
}

export function analyzeStream(result: IngestResult, session_id: string, boot_id: string, windowS: number): StreamReport {
  const { samples, events } = splitStream(result, session_id, boot_id);
  const gaps = result.tracker.gaps(session_id, boot_id);

  const nullCounts = { bt: 0, et: 0, xt: 0 } as Record<Channel, number>;
  const faultCounts = { bt: {}, et: {}, xt: {} } as Record<Channel, Partial<Record<FaultCode, number>>>;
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

  // 依序號重播事件；不合法事件保留紀錄但不計入指標
  const pre = startPreheat(initialProgress());
  let progress: RoastProgress = pre.ok ? pre.progress : initialProgress();
  const evReport: StreamReport['events'] = [];
  for (const e of events) {
    const r = applyEvent(progress, e.event, e.elapsed_ms);
    if (r.ok) {
      progress = r.progress;
      evReport.push({ seq: e.seq, event: e.event, elapsed_ms: e.elapsed_ms, source: e.source, accepted: true });
    } else {
      evReport.push({ seq: e.seq, event: e.event, elapsed_ms: e.elapsed_ms, source: e.source, accepted: false, reason: r.reason });
    }
  }

  const btRor = computeRor(
    samples.map((s) => ({ elapsed_ms: s.elapsed_ms, value: s.bt })),
    { windowS },
  );
  const chargeMs = progress.events.CHARGE;
  const dropMs = progress.events.DROP;
  let btMax: number | null = null;
  let btAtDrop: number | null = null;
  samples.forEach((s, i) => {
    const r = btRor[i] ?? null;
    if (r === null) return;
    // 最大 RoR 只看入豆後（入豆瞬間探棒驟降不算）且回溫點之後
    const from = progress.events.TP ?? chargeMs;
    if (from !== undefined && s.elapsed_ms >= from && (dropMs === undefined || s.elapsed_ms <= dropMs)) {
      btMax = btMax === null ? r : Math.max(btMax, r);
    }
    if (dropMs !== undefined && s.elapsed_ms <= dropMs) btAtDrop = r;
  });

  return {
    session_id,
    boot_id,
    samples: samples.length,
    events: evReport,
    gaps,
    missingSeqCount: gaps.reduce((n, [a, b]) => n + (b - a + 1), 0),
    interval: {
      mean_ms: samples.length > 1 ? sumDt / (samples.length - 1) : null,
      max_ms: maxDt,
    },
    nullCounts,
    faultCounts,
    phases: phaseMetrics(progress.events),
    ror: { window_s: windowS, bt_max: btMax, bt_at_drop: btAtDrop },
    finalState: progress.state,
  };
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return '未知';
  const total = Math.round(ms / 1000);
  const sign = total < 0 ? '-' : '';
  const a = Math.abs(total);
  return `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
}

const fmt = (x: number | null, digits = 1, unit = ''): string => (x === null ? '未知' : `${x.toFixed(digits)}${unit}`);

export function formatReport(r: StreamReport, sourceLabel: string): string {
  const charge = r.events.find((e) => e.accepted && e.event === 'CHARGE')?.elapsed_ms;
  const lines: string[] = [];
  lines.push(`批次 ${r.session_id}（boot ${r.boot_id}）`);
  lines.push(`資料來源：${sourceLabel}`);
  lines.push(`樣本：${r.samples} 筆；缺漏序號：${r.missingSeqCount}；平均間隔 ${fmt(r.interval.mean_ms, 0, ' ms')}；最大間隔 ${fmt(r.interval.max_ms, 0, ' ms')}`);
  for (const ch of CHANNELS) {
    const faults = Object.entries(r.faultCounts[ch]).map(([k, v]) => `${k}×${v}`).join(', ');
    if (r.nullCounts[ch] > 0) lines.push(`  ${ch.toUpperCase()} 無效值 ${r.nullCounts[ch]} 筆${faults ? `（${faults}）` : ''}`);
  }
  lines.push('事件（相對入豆）：');
  if (r.events.length === 0) lines.push('  （無）');
  for (const e of r.events) {
    const rel = charge !== undefined ? formatDuration(e.elapsed_ms - charge) : '未知';
    const mark = e.accepted ? '' : ` ✗ 未採用：${e.reason}`;
    lines.push(`  ${e.event.padEnd(8)} ${rel.padStart(6)}  [${e.source}]${mark}`);
  }
  const p = r.phases;
  lines.push('階段：');
  lines.push(`  總時間 ${formatDuration(p.total_ms)}｜乾燥 ${formatDuration(p.drying_ms)}｜梅納 ${formatDuration(p.maillard_ms)}｜發展 ${formatDuration(p.development_ms)}`);
  lines.push(`  DTR ${p.dtr === null ? '未知' : `${(p.dtr * 100).toFixed(1)}%`}`);
  lines.push(`RoR（${r.ror.window_s} 秒視窗）：BT 最大 ${fmt(r.ror.bt_max, 1, ' °C/min')}；下豆時 ${fmt(r.ror.bt_at_drop, 1, ' °C/min')}`);
  lines.push(`最終狀態：${r.finalState}`);
  return lines.join('\n');
}
