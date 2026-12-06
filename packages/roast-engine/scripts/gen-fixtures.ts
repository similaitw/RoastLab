/**
 * 產生 roast-engine 黃金測試向量。預期值由解析解決定，不呼叫被測實作，
 * 讓 TS 與日後的 C++ 韌體實作以同一批資料驗證。
 * 執行：pnpm --filter @roastlab/roast-engine gen:fixtures
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

type Point = [t_ms: number, value: number | null];
interface RorQuery {
  t_ms: number;
  expected: number | null;
  tolerance: number;
}

const root = fileURLToPath(new URL('../fixtures/', import.meta.url));
const write = (sub: string, name: string, data: object) => {
  mkdirSync(root + sub, { recursive: true });
  writeFileSync(`${root}${sub}/${name}.json`, `${JSON.stringify(data, null, 2)}\n`);
};

const INTERVAL = 500;
const series = (durationMs: number, f: (t: number) => number | null): Point[] => {
  const out: Point[] = [];
  for (let t = 0; t <= durationMs; t += INTERVAL) out.push([t, f(t)]);
  return out;
};
/** °C/min 斜率轉為每毫秒。 */
const perMs = (cPerMin: number) => cPerMin / 60_000;

const ror = (name: string, description: string, options: object, points: Point[], queries: RorQuery[]) =>
  write('ror', name, { description, options, points, queries });

ror('constant', '固定溫度 RoR 為 0', { windowMs: 15000 }, series(30_000, () => 200), [
  { t_ms: 20_000, expected: 0, tolerance: 1e-9 },
]);

ror('linear-10', '線性升溫 10 °C/min；涵蓋不足時為 null', { windowMs: 15000 }, series(30_000, (t) => 100 + perMs(10) * t), [
  { t_ms: 20_000, expected: 10, tolerance: 1e-9 },
  { t_ms: 30_000, expected: 10, tolerance: 1e-9 },
  { t_ms: 4_000, expected: null, tolerance: 0 },
]);

ror(
  'linear-with-nulls',
  '每三點缺一點仍得正確斜率，缺值不補',
  { windowMs: 15000 },
  series(30_000, (t) => (t % 1500 === 0 ? null : 150 + perMs(10) * t)),
  [{ t_ms: 25_000, expected: 10, tolerance: 1e-9 }],
);

ror(
  'stale-sensor',
  '感測器 20 秒後斷線：超過 1.5 秒無有效值即為 null',
  { windowMs: 15000 },
  series(30_000, (t) => (t > 20_000 ? null : 100 + perMs(10) * t)),
  [
    { t_ms: 20_000, expected: 10, tolerance: 1e-9 },
    { t_ms: 21_500, expected: 10, tolerance: 1e-9 },
    { t_ms: 22_000, expected: null, tolerance: 0 },
  ],
);

ror('falling', '入豆後下降 -30 °C/min', { windowMs: 15000 }, series(20_000, (t) => 200 - perMs(30) * t), [
  { t_ms: 20_000, expected: -30, tolerance: 1e-9 },
]);

ror(
  'piecewise-window-5s',
  '前 60 秒 12 °C/min、之後 6 °C/min；5 秒視窗於轉折後 10 秒只反映新斜率',
  { windowMs: 5000 },
  series(90_000, (t) => (t <= 60_000 ? 100 + perMs(12) * t : 100 + perMs(12) * 60_000 + perMs(6) * (t - 60_000))),
  [
    { t_ms: 70_000, expected: 6, tolerance: 1e-9 },
    { t_ms: 50_000, expected: 12, tolerance: 1e-9 },
  ],
);

ror(
  'quantized-025',
  'MAX31855／MAX6675 解析度 0.25 °C 量化後，15 秒視窗誤差在 0.2 °C/min 內',
  { windowMs: 15000 },
  series(60_000, (t) => Math.round((120 + perMs(9) * t) * 4) / 4),
  [{ t_ms: 45_000, expected: 9, tolerance: 0.2 }],
);

const ev = (event: string, elapsed_ms: number, value: number | null = null) => ({ event, elapsed_ms, value });
const min = (m: number, s = 0) => (m * 60 + s) * 1000;

write('metrics', 'full-roast', {
  description: '完整事件：各階段時間與 DTR',
  input: {
    events: [
      ev('CHARGE', min(1)),
      ev('POWER', min(1), 80),
      ev('TP', min(2)),
      ev('DRY_END', min(5)),
      ev('FC_START', min(9)),
      ev('DROP', min(11)),
      ev('COOL_END', min(15)),
    ],
    greenWeightG: 200,
    roastedWeightG: 170,
  },
  expected: {
    totalMs: min(10),
    dryingMs: min(4),
    maillardMs: min(4),
    developmentMs: min(2),
    dtrPct: 20,
    weightLossPct: 15,
    eventTimes: { CHARGE: 0, TP: min(1), DRY_END: min(4), FC_START: min(8), DROP: min(10), COOL_END: min(14) },
  },
});

write('metrics', 'missing-dry-end', {
  description: '缺 DRY_END：乾燥與梅納未知，發展時間與 DTR 仍可算',
  input: {
    events: [ev('CHARGE', 0), ev('FC_START', min(8)), ev('DROP', min(10))],
    greenWeightG: null,
    roastedWeightG: 170,
  },
  expected: {
    totalMs: min(10),
    dryingMs: null,
    maillardMs: null,
    developmentMs: min(2),
    dtrPct: 20,
    weightLossPct: null,
    eventTimes: { CHARGE: 0, FC_START: min(8), DROP: min(10) },
  },
});

write('metrics', 'no-charge', {
  description: '缺 CHARGE：所有相對時間皆未知，不以 0 代替',
  input: { events: [ev('FC_START', min(8)), ev('DROP', min(10))] },
  expected: {
    totalMs: null,
    dryingMs: null,
    maillardMs: null,
    developmentMs: min(2),
    dtrPct: null,
    weightLossPct: null,
    eventTimes: {},
  },
});

console.log(`已輸出 ${root}`);
