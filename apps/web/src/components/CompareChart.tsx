import { useEffect, useMemo, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { alignByCharge, buildOverlay } from '../history/compare';
import type { RoastRecord } from '../history/types';
import { tempRange, xRange } from '../chartScales';

interface Props {
  /** 已有 CHARGE、要疊圖的紀錄（依顯示順序，最多 3 筆）。 */
  records: readonly RoastRecord[];
  theme: string;
  showEt: boolean;
  showRor: boolean;
}

export const COMPARE_LETTERS = ['A', 'B', 'C'] as const;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const compareColorVar = (i: number) => `--cmp-${(i % 3) + 1}`;

const mmss = (sec: number) => {
  const sign = sec < 0 ? '-' : '';
  const s = Math.round(Math.abs(sec));
  return `${sign}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const num = (_u: uPlot, v: number | null) => (v == null ? '--' : v.toFixed(1));

/** 每筆紀錄佔 3 條數列：BT、ET、BT RoR。 */
const PER = 3;

/** 歷史比較圖：以入豆（CHARGE）為 0 對齊，疊 BT（可選 ET、BT RoR）。與即時 Chart 元件分開，互不影響。 */
export function CompareChart({ records, theme, showEt, showRor }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const showRef = useRef({ showEt, showRor });
  showRef.current = { showEt, showRor };

  const aligned = useMemo(() => records.map((r) => alignByCharge(r)), [records]);
  const overlay = useMemo(() => buildOverlay(aligned), [aligned]);
  // 里程碑標記：一爆與下豆（秒，相對入豆）
  const markers = useMemo(
    () =>
      records.map((r, i) => {
        const charge = aligned[i]!.chargeMs ?? 0;
        return r.events.filter((e) => e.event === 'FC_START' || e.event === 'DROP').map((e) => ({ sec: (e.elapsed_ms - charge) / 1000, label: e.event === 'DROP' ? '下豆' : '一爆' }));
      }),
    [records, aligned],
  );

  useEffect(() => {
    const el = host.current!;
    const text = css('--text-muted');
    const grid = css('--grid');
    const axis = {
      stroke: text,
      font: '11px system-ui, sans-serif',
      labelFont: '11px system-ui, sans-serif',
      grid: { stroke: grid, width: 1 },
      ticks: { stroke: grid },
    };
    const series: uPlot.Series[] = [{ label: '入豆後', value: (_u, v) => (v == null ? '--' : mmss(v)) }];
    records.forEach((r, i) => {
      const color = css(compareColorVar(i));
      const name = `${COMPARE_LETTERS[i]}${r.simulated ? '（模擬）' : ''}`;
      series.push(
        { label: `${name} BT`, scale: 'temp', stroke: color, width: 2.25, spanGaps: true, value: num },
        { label: `${name} ET`, scale: 'temp', stroke: color, width: 1.25, dash: [6, 4], spanGaps: true, value: num },
        { label: `${name} RoR`, scale: 'ror', stroke: color, width: 1, dash: [2, 3], spanGaps: true, value: num },
      );
    });
    const opts: uPlot.Options = {
      width: el.clientWidth,
      height: el.clientHeight,
      scales: {
        x: { time: false, range: (_u, min, max) => xRange(min, max) },
        temp: { auto: true, range: (_u, min, max) => tempRange(min, max) },
        ror: { range: [-10, 40] },
      },
      axes: [
        { ...axis, values: (_u, vals) => vals.map(mmss) },
        { ...axis, scale: 'temp', label: '°C', labelSize: 18 },
        { ...axis, scale: 'ror', side: 1, label: 'RoR °C/min', labelSize: 18, grid: { show: false } },
      ],
      series,
      cursor: { drag: { x: true, y: false } },
      legend: { live: true },
      hooks: {
        draw: [
          (u) => {
            const ctx = u.ctx;
            const dpr = devicePixelRatio;
            const { top, height, left, width } = u.bbox;
            ctx.save();
            ctx.font = `600 ${10 * dpr}px system-ui, sans-serif`;
            ctx.textBaseline = 'top';
            markers.forEach((list, i) => {
              ctx.strokeStyle = css(compareColorVar(i));
              ctx.fillStyle = ctx.strokeStyle;
              ctx.lineWidth = dpr;
              ctx.setLineDash([2 * dpr, 4 * dpr]);
              for (const m of list) {
                const x = u.valToPos(m.sec, 'x', true);
                if (x < left || x > left + width) continue;
                ctx.beginPath();
                ctx.moveTo(x, top);
                ctx.lineTo(x, top + height);
                ctx.stroke();
                // 每筆紀錄的一爆、下豆各占一列，避免標籤互相重疊
                const row = m.label === '下豆' ? markers.length + i : i;
                ctx.fillText(`${COMPARE_LETTERS[i]} ${m.label}`, x + 3 * dpr, top + 4 * dpr + row * 13 * dpr);
              }
            });
            ctx.restore();
          },
        ],
      },
    };
    const data: uPlot.AlignedData = [overlay.x, ...overlay.series.flatMap((s) => [s.bt, s.et, s.btRor])];
    const u = new uPlot(opts, data, el);
    plot.current = u;
    const applyShow = () => {
      for (let i = 0; i < records.length; i++) {
        u.setSeries(1 + i * PER + 1, { show: showRef.current.showEt });
        u.setSeries(1 + i * PER + 2, { show: showRef.current.showRor });
      }
    };
    applyShow();
    const fit = () => {
      const legend = u.root.querySelector<HTMLElement>('.u-legend')?.offsetHeight ?? 0;
      u.setSize({ width: el.clientWidth, height: Math.max(220, el.clientHeight - legend) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => {
      ro.disconnect();
      u.destroy();
      plot.current = null;
    };
  }, [records, overlay, markers, theme]);

  useEffect(() => {
    const u = plot.current;
    if (!u) return;
    for (let i = 0; i < records.length; i++) {
      u.setSeries(1 + i * PER + 1, { show: showEt });
      u.setSeries(1 + i * PER + 2, { show: showRor });
    }
  }, [showEt, showRor, records.length]);

  return <div className="chart compare-chart" ref={host} title="拖曳可放大時間範圍，雙擊還原" />;
}
