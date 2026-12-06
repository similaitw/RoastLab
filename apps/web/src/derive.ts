import { isMilestone, type Event, type MilestoneEvent, type Sample, type Status } from '@roastlab/protocol';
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

export function lcdInput(view: RoastView, status: Status | null, clockS: number, connected: boolean): LcdInput {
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
  };
}

export function formatClock(ms: number | null): string {
  if (ms === null) return '--:--';
  const sign = ms < 0 ? '-' : '';
  const s = Math.floor(Math.abs(ms) / 1000);
  return `${sign}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
