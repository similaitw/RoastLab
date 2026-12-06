import type { MilestoneEvent } from '@roastlab/protocol';
import { computeMetrics, RoRCalculator } from '@roastlab/roast-engine';
import type { RoastRecord } from './types';

/** 比較最多同時疊幾條。 */
export const MAX_COMPARE = 3;

export interface AlignedSeries {
  id: string;
  title: string;
  simulated: boolean;
  /** CHARGE 的 elapsed_ms；缺少時為 null，該紀錄無法以入豆對齊。 */
  chargeMs: number | null;
  /** 相對 CHARGE 的毫秒（入豆前為負）。 */
  tMs: number[];
  bt: (number | null)[];
  et: (number | null)[];
  btRor: (number | null)[];
}

/** 以 CHARGE 為 0 對齊單筆紀錄；RoR 以原始 elapsed_ms 計算，無效值維持 null。 */
export function alignByCharge(record: RoastRecord, rorWindowMs = 15_000): AlignedSeries {
  let chargeMs: number | null = null;
  for (const e of record.events) if (e.event === 'CHARGE') chargeMs = e.elapsed_ms;
  const out: AlignedSeries = { id: record.id, title: record.title, simulated: record.simulated, chargeMs, tMs: [], bt: [], et: [], btRor: [] };
  if (chargeMs === null) return out;
  const calc = new RoRCalculator({ windowMs: rorWindowMs });
  for (const s of record.samples) {
    out.tMs.push(s.elapsed_ms - chargeMs);
    out.bt.push(s.bt);
    out.et.push(s.et);
    out.btRor.push(calc.push(s.elapsed_ms, s.bt));
  }
  return out;
}

export interface OverlayData {
  /** 聯集時間軸（秒，相對 CHARGE），遞增且不重複。 */
  x: number[];
  /** 依輸入順序，每筆紀錄的各數列，與 x 等長；該時間點沒有樣本者為 null。 */
  series: Array<{ bt: (number | null)[]; et: (number | null)[]; btRor: (number | null)[] }>;
}

/**
 * 把多筆已對齊的數列合併到共用 x 軸（uPlot 需要共用 x）。取各紀錄樣本時間的聯集，
 * 不內插、不重採樣，缺的位置為 null（繪圖時以 spanGaps 連線）。
 * 只接受有 CHARGE 的數列。
 */
export function buildOverlay(list: readonly AlignedSeries[]): OverlayData {
  const usable = list.filter((s) => s.chargeMs !== null);
  const times = new Set<number>();
  for (const s of usable) for (const t of s.tMs) times.add(t);
  const xMs = [...times].sort((a, b) => a - b);
  const index = new Map(xMs.map((t, i) => [t, i]));
  const series = usable.map((s) => {
    const bt = new Array<number | null>(xMs.length).fill(null);
    const et = new Array<number | null>(xMs.length).fill(null);
    const btRor = new Array<number | null>(xMs.length).fill(null);
    s.tMs.forEach((t, i) => {
      const j = index.get(t)!;
      bt[j] = s.bt[i] ?? null;
      et[j] = s.et[i] ?? null;
      btRor[j] = s.btRor[i] ?? null;
    });
    return { bt, et, btRor };
  });
  return { x: xMs.map((t) => t / 1000), series };
}

/** 對照表顯示的里程碑（CHARGE 恆為 0 不列出，COOL_END 與烘焙曲線關係小不列出）。 */
export const TABLE_MILESTONES: readonly MilestoneEvent[] = ['TP', 'DRY_END', 'FC_START', 'FC_END', 'SC_START', 'SC_END', 'DROP'];

export interface CompareColumn {
  id: string;
  title: string;
  simulated: boolean;
  /** 各里程碑相對 CHARGE 的毫秒；未標記或缺 CHARGE 為 null（未知）。 */
  times: Record<MilestoneEvent, number | null>;
  /** 各里程碑當下的 BT；找不到有效值為 null。 */
  bt: Record<MilestoneEvent, number | null>;
  totalMs: number | null;
  dryingMs: number | null;
  maillardMs: number | null;
  developmentMs: number | null;
  dtrPct: number | null;
}

/** 計算單筆紀錄的對照表欄位；缺事件的指標為 null，不推估。 */
export function compareColumn(record: RoastRecord): CompareColumn {
  const timeline = record.events.map((e) => ({ event: e.event, elapsed_ms: e.elapsed_ms, value: e.value }));
  const m = computeMetrics({ events: timeline, bt: record.samples.map((s) => ({ t_ms: s.elapsed_ms, value: s.bt })) });
  const times = {} as Record<MilestoneEvent, number | null>;
  const bt = {} as Record<MilestoneEvent, number | null>;
  for (const e of [...TABLE_MILESTONES, 'CHARGE' as const]) {
    times[e] = m.eventTimes[e] ?? null;
    bt[e] = m.eventBt[e] ?? null;
  }
  return {
    id: record.id,
    title: record.title,
    simulated: record.simulated,
    times,
    bt,
    totalMs: m.totalMs,
    dryingMs: m.dryingMs,
    maillardMs: m.maillardMs,
    developmentMs: m.developmentMs,
    dtrPct: m.dtrPct,
  };
}

/** 切換勾選；已滿 MAX_COMPARE 條時不再加入。 */
export function toggleSelection(selected: readonly string[], id: string): string[] {
  if (selected.includes(id)) return selected.filter((s) => s !== id);
  if (selected.length >= MAX_COMPARE) return [...selected];
  return [...selected, id];
}
