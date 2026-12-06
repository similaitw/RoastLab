import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { MilestoneEvent } from '@roastlab/protocol';
import type { ChartData } from './derive';
import { scaleUsable, tempRange, xRange } from './chartScales';

export interface SeriesVisibility {
  bt: boolean;
  et: boolean;
  xt: boolean;
  btRor: boolean;
  etRor: boolean;
}

interface Props {
  data: ChartData;
  /** 里程碑事件於 x 軸的秒數 */
  markers: Partial<Record<MilestoneEvent, number>>;
  theme: string;
  visible: SeriesVisibility;
}

/** uPlot 數列索引（0 為 x 軸）。 */
const SERIES_INDEX: Record<keyof SeriesVisibility, number> = { bt: 1, et: 2, xt: 3, btRor: 4, etRor: 5 };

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

export function Chart({ data, markers, theme, visible }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const markersRef = useRef(markers);
  const userZoomed = useRef(false);
  const visibleRef = useRef(visible);
  markersRef.current = markers;
  visibleRef.current = visible;

  useEffect(() => {
    const el = host.current!;
    const text = css('--text-muted');
    const fontSize = 11;
    const grid = css('--grid');
    const axis = {
      stroke: text,
      font: `${fontSize}px system-ui, sans-serif`,
      labelFont: `${fontSize}px system-ui, sans-serif`,
      grid: { stroke: grid, width: 1 },
      ticks: { stroke: grid },
    };
    const opts: uPlot.Options = {
      width: el.clientWidth,
      height: el.clientHeight,
      scales: {
        // 範圍函式保證沒有資料時仍有刻度（見 chartScales.ts）
        x: { time: false, range: (_u, min, max) => xRange(min, max) },
        temp: { auto: true, range: (_u, min, max) => tempRange(min, max) },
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
      legend: { live: true },
      hooks: {
        // 只有真的拖曳出範圍才算放大；單純點一下不算
        setSelect: [(u) => (userZoomed.current = u.select.width > 0)],
        draw: [
          (u) => {
            const ctx = u.ctx;
            const dpr = devicePixelRatio;
            const { top, height, left, width } = u.bbox;
            ctx.save();
            ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
            ctx.textBaseline = 'middle';
            const entries = Object.entries(markersRef.current).sort((a, b) => a[1] - b[1]);
            let lastRight = -Infinity;
            let row = 0;
            for (const [name, sec] of entries) {
              const x = u.valToPos(sec, 'x', true);
              if (x < left || x > left + width) continue;
              ctx.strokeStyle = css('--marker');
              ctx.lineWidth = dpr;
              ctx.setLineDash([3 * dpr, 4 * dpr]);
              ctx.beginPath();
              ctx.moveTo(x, top);
              ctx.lineTo(x, top + height);
              ctx.stroke();
              // 標籤：膠囊底色；與前一個重疊時往下一列
              const label = MARKER_LABEL[name as MilestoneEvent];
              const w = ctx.measureText(label).width + 10 * dpr;
              const h = 18 * dpr;
              row = x - w / 2 < lastRight + 4 * dpr ? (row + 1) % 3 : 0;
              const lx = Math.min(Math.max(x - w / 2, left), left + width - w);
              const ly = top + 4 * dpr + row * (h + 3 * dpr);
              ctx.setLineDash([]);
              ctx.fillStyle = css('--marker-bg');
              ctx.beginPath();
              // 舊版 Safari 沒有 roundRect，退回直角矩形
              if (typeof ctx.roundRect === 'function') ctx.roundRect(lx, ly, w, h, 9 * dpr);
              else ctx.rect(lx, ly, w, h);
              ctx.fill();
              ctx.fillStyle = css('--marker-text');
              ctx.fillText(label, lx + 5 * dpr, ly + h / 2);
              lastRight = lx + w;
            }
            ctx.restore();
          },
        ],
      },
    };
    const u = new uPlot(opts, toAligned(data), el);
    plot.current = u;
    for (const [k, i] of Object.entries(SERIES_INDEX)) u.setSeries(i, { show: visibleRef.current[k as keyof SeriesVisibility] });
    const resetZoom = () => {
      userZoomed.current = false;
    };
    el.addEventListener('dblclick', resetZoom);
    // 圖例在畫布下方，需從容器高度扣除，避免溢出蓋到其他元素
    const fit = () => {
      const legend = u.root.querySelector<HTMLElement>('.u-legend')?.offsetHeight ?? 0;
      u.setSize({ width: el.clientWidth, height: Math.max(160, el.clientHeight - legend) });
    };
    fit();
    const ro = new ResizeObserver(fit);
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
    const u = plot.current;
    if (!u) return;
    // 資料清空（重新開始、換批次）時取消放大，回到跟隨最新資料
    if (data.x.length === 0) userZoomed.current = false;
    const x = u.scales.x;
    if (userZoomed.current && !scaleUsable(x?.min, x?.max)) userZoomed.current = false;
    u.setData(toAligned(data), !userZoomed.current);
  }, [data, markers]);

  useEffect(() => {
    const u = plot.current;
    if (!u) return;
    for (const [k, i] of Object.entries(SERIES_INDEX)) {
      const show = visible[k as keyof SeriesVisibility];
      if (u.series[i]!.show !== show) u.setSeries(i, { show });
    }
  }, [visible]);

  return (
    <div className="chart-box">
      <div className="chart" ref={host} title="拖曳可放大時間範圍，雙擊恢復跟隨最新資料" />
      {data.x.length === 0 && <p className="chart-empty">尚無曲線資料：按「開始監測」後開始繪製</p>}
    </div>
  );
}
