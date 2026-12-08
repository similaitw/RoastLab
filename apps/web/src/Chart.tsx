import { useEffect, useMemo, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { MilestoneEvent } from '@roastlab/protocol';
import type { ChartData } from './derive';
import { mergeExtent, scaleUsable, tempRange, xRange } from './chartScales';

export interface SeriesVisibility {
  bt: boolean;
  btRor: boolean;
}

/** 參考曲線疊圖資料；x 為距參考 CHARGE（或第一筆樣本）的秒數，與即時曲線 x 軸同一座標。 */
export interface ChartReference {
  t: number[];
  bt: (number | null)[];
  ror?: (number | null)[];
  markers?: Partial<Record<MilestoneEvent, number>>;
}

interface Props {
  data: ChartData;
  markers: Partial<Record<MilestoneEvent, number>>;
  theme: string;
  visible: SeriesVisibility;
  reference?: ChartReference | null;
}

/** uPlot 數列索引（0 為 x 軸，1 為 BT，2 為 BT RoR）。 */
const SERIES_INDEX: Record<keyof SeriesVisibility, number> = { bt: 1, btRor: 2 };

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

const toAligned = (d: ChartData): uPlot.AlignedData => [d.x, d.bt, d.btRor];

interface RefExtent {
  t: [number, number] | null;
  bt: [number, number] | null;
}

function refExtent(r: ChartReference | null | undefined): RefExtent {
  if (!r || r.t.length === 0) return { t: null, bt: null };
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of r.bt) {
    if (v === null || !Number.isFinite(v)) continue;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return { t: [r.t[0]!, r.t[r.t.length - 1]!], bt: lo <= hi ? [lo, hi] : null };
}

function strokePath(u: uPlot, xs: readonly number[], ys: readonly (number | null)[], scale: string) {
  const ctx = u.ctx;
  let open = false;
  ctx.beginPath();
  for (let i = 0; i < xs.length; i++) {
    const y = ys[i];
    if (y === null || y === undefined || !Number.isFinite(y)) {
      open = false;
      continue;
    }
    const px = u.valToPos(xs[i]!, 'x', true);
    const py = u.valToPos(y, scale, true);
    if (open) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
    open = true;
  }
  ctx.stroke();
}

function drawReference(u: uPlot, r: ChartReference, showRor: boolean) {
  const ctx = u.ctx;
  const dpr = devicePixelRatio;
  const { top, height, left, width } = u.bbox;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, width, height);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = css('--ref-bt');
  ctx.lineWidth = 2 * dpr;
  ctx.setLineDash([7 * dpr, 5 * dpr]);
  strokePath(u, r.t, r.bt, 'temp');
  if (showRor && r.ror) {
    ctx.strokeStyle = css('--ref-ror');
    ctx.lineWidth = 1.25 * dpr;
    ctx.setLineDash([2 * dpr, 4 * dpr]);
    strokePath(u, r.t, r.ror, 'ror');
  }
  const entries = Object.entries(r.markers ?? {}).sort((a, b) => a[1] - b[1]);
  ctx.font = `${10 * dpr}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  let lastRight = -Infinity;
  let row = 0;
  for (const [name, sec] of entries) {
    const x = u.valToPos(sec, 'x', true);
    if (x < left || x > left + width) continue;
    ctx.strokeStyle = css('--ref-marker');
    ctx.lineWidth = dpr;
    ctx.setLineDash([1 * dpr, 3 * dpr]);
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + height);
    ctx.stroke();
    const label = `參考 ${MARKER_LABEL[name as MilestoneEvent]}`;
    const w = ctx.measureText(label).width + 8 * dpr;
    const h = 15 * dpr;
    row = x - w / 2 < lastRight + 4 * dpr ? (row + 1) % 2 : 0;
    const lx = Math.min(Math.max(x - w / 2, left), left + width - w);
    const ly = top + height - h - 4 * dpr - row * (h + 3 * dpr);
    ctx.setLineDash([]);
    ctx.fillStyle = css('--panel');
    ctx.strokeStyle = css('--ref-marker');
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(lx, ly, w, h, 7 * dpr);
    else ctx.rect(lx, ly, w, h);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = css('--text-muted');
    ctx.fillText(label, lx + 4 * dpr, ly + h / 2);
    lastRight = lx + w;
  }
  ctx.restore();
}

export function Chart({ data, markers, theme, visible, reference = null }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const markersRef = useRef(markers);
  const userZoomed = useRef(false);
  const visibleRef = useRef(visible);
  markersRef.current = markers;
  visibleRef.current = visible;
  const referenceRef = useRef(reference);
  referenceRef.current = reference;
  const extent = useMemo(() => refExtent(reference), [reference]);
  const extentRef = useRef(extent);
  extentRef.current = extent;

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
        x: { time: false, range: (_u, min, max) => xRange(...mergeExtent(min, max, extentRef.current.t)) },
        temp: { auto: true, range: (_u, min, max) => tempRange(...mergeExtent(min, max, extentRef.current.bt)) },
        ror: { range: [-10, 40] },
      },
      axes: [
        { ...axis, values: (_u, vals) => vals.map(mmss) },
        { ...axis, scale: 'temp', label: 'BT °C', labelSize: 18 },
        { ...axis, scale: 'ror', side: 1, label: 'RoR °C/min', labelSize: 18, grid: { show: false } },
      ],
      series: [
        { label: '時間', value: (_u, v) => (v == null ? '--' : mmss(v)) },
        { label: 'BT 豆溫', scale: 'temp', stroke: css('--bt'), width: 2.5, value: (_u, v) => (v == null ? '--' : v.toFixed(1)) },
        { label: 'BT RoR', scale: 'ror', stroke: css('--bt-ror'), width: 1.75, dash: [6, 4], value: (_u, v) => (v == null ? '--' : v.toFixed(1)) },
      ],
      cursor: { drag: { x: true, y: false } },
      legend: { live: true },
      hooks: {
        setSelect: [(u) => (userZoomed.current = u.select.width > 0)],
        drawAxes: [
          (u) => {
            const r = referenceRef.current;
            if (r && r.t.length > 0) drawReference(u, r, visibleRef.current.btRor);
          },
        ],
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
              const label = MARKER_LABEL[name as MilestoneEvent];
              const w = ctx.measureText(label).width + 10 * dpr;
              const h = 18 * dpr;
              row = x - w / 2 < lastRight + 4 * dpr ? (row + 1) % 3 : 0;
              const lx = Math.min(Math.max(x - w / 2, left), left + width - w);
              const ly = top + 4 * dpr + row * (h + 3 * dpr);
              ctx.setLineDash([]);
              ctx.fillStyle = css('--marker-bg');
              ctx.beginPath();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);

  useEffect(() => {
    const u = plot.current;
    if (!u) return;
    if (data.x.length === 0) userZoomed.current = false;
    const x = u.scales.x;
    if (userZoomed.current && !scaleUsable(x?.min, x?.max)) userZoomed.current = false;
    u.setData(toAligned(data), !userZoomed.current);
  }, [data, markers]);

  const firstRef = useRef(true);
  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    const u = plot.current;
    if (!u) return;
    if (userZoomed.current) u.redraw(false);
    else u.setData(toAligned(data), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference]);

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
      {data.x.length === 0 && <p className="chart-empty">尚無曲線資料：連接 ESP32 後按「開始監測」開始繪製</p>}
    </div>
  );
}
