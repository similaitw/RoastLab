import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { MilestoneEvent } from '@roastlab/protocol';
import type { ChartData } from './derive';

interface Props {
  data: ChartData;
  /** 里程碑事件於 x 軸的秒數 */
  markers: Partial<Record<MilestoneEvent, number>>;
  theme: string;
}

const MARKER_LABEL: Record<MilestoneEvent, string> = {
  CHARGE: '入豆',
  TP: '回溫',
  DRY_END: '轉黃',
  FC_START: '一爆',
  FC_END: '一爆結束',
  SC_START: '二爆',
  SC_END: '二爆結束',
  DROP: '下豆',
  COOL_END: '冷卻完成',
};

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const mmss = (sec: number) => {
  const sign = sec < 0 ? '-' : '';
  const s = Math.round(Math.abs(sec));
  return `${sign}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const toAligned = (d: ChartData): uPlot.AlignedData => [d.x, d.bt, d.et, d.xt, d.btRor, d.etRor];

export function Chart({ data, markers, theme }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const markersRef = useRef(markers);
  const userZoomed = useRef(false);
  markersRef.current = markers;

  useEffect(() => {
    const el = host.current!;
    const text = css('--text-muted');
    const grid = css('--grid');
    const axis = { stroke: text, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid } };
    const opts: uPlot.Options = {
      width: el.clientWidth,
      height: el.clientHeight,
      scales: {
        x: { time: false },
        temp: { auto: true },
        // RoR 固定合理範圍，避免入豆瞬間的大負值壓扁整條曲線
        ror: { range: [-10, 40] },
      },
      axes: [
        { ...axis, values: (_u, vals) => vals.map(mmss) },
        { ...axis, scale: 'temp', label: '°C', labelSize: 18 },
        { ...axis, scale: 'ror', side: 1, label: 'RoR °C/min', labelSize: 18, grid: { show: false } },
      ],
      series: [
        { label: '時間', value: (_u, v) => (v == null ? '--' : mmss(v)) },
        { label: 'BT', scale: 'temp', stroke: css('--bt'), width: 2.25, value: (_u, v) => (v == null ? '--' : v.toFixed(1)) },
        { label: 'ET', scale: 'temp', stroke: css('--et'), width: 1.75, value: (_u, v) => (v == null ? '--' : v.toFixed(1)) },
        { label: 'XT', scale: 'temp', stroke: css('--xt'), width: 1.25, value: (_u, v) => (v == null ? '--' : v.toFixed(1)) },
        { label: 'BT RoR', scale: 'ror', stroke: css('--bt-ror'), width: 1.5, dash: [6, 4], value: (_u, v) => (v == null ? '--' : v.toFixed(1)) },
        { label: 'ET RoR', scale: 'ror', stroke: css('--et-ror'), width: 1, dash: [2, 4], value: (_u, v) => (v == null ? '--' : v.toFixed(1)) },
      ],
      cursor: { drag: { x: true, y: false } },
      hooks: {
        setSelect: [() => (userZoomed.current = true)],
        draw: [
          (u) => {
            const ctx = u.ctx;
            const { top, height } = u.bbox;
            ctx.save();
            ctx.font = `${12 * devicePixelRatio}px system-ui, sans-serif`;
            ctx.fillStyle = text;
            ctx.strokeStyle = css('--marker');
            ctx.setLineDash([4 * devicePixelRatio, 4 * devicePixelRatio]);
            let row = 0;
            for (const [name, sec] of Object.entries(markersRef.current)) {
              const x = u.valToPos(sec, 'x', true);
              if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) continue;
              ctx.beginPath();
              ctx.moveTo(x, top);
              ctx.lineTo(x, top + height);
              ctx.stroke();
              ctx.fillText(MARKER_LABEL[name as MilestoneEvent], x + 4 * devicePixelRatio, top + (14 + 14 * (row++ % 3)) * devicePixelRatio);
            }
            ctx.restore();
          },
        ],
      },
    };
    const u = new uPlot(opts, toAligned(data), el);
    plot.current = u;
    const resetZoom = () => {
      userZoomed.current = false;
    };
    el.addEventListener('dblclick', resetZoom);
    const ro = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      el.removeEventListener('dblclick', resetZoom);
      u.destroy();
      plot.current = null;
    };
    // 只在主題改變時重建；資料更新走 setData
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);

  useEffect(() => {
    plot.current?.setData(toAligned(data), !userZoomed.current);
  }, [data, markers]);

  return <div className="chart" ref={host} title="拖曳可放大時間範圍，雙擊恢復跟隨最新資料" />;
}
