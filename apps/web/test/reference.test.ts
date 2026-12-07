import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Event, MilestoneEvent, Sample } from '@roastlab/protocol';
import { RECORD_SCHEMA_VERSION, createMemoryStore, type RoastRecord } from '../src/history/types';
import {
  buildReferenceCurve,
  deltaToReference,
  interpolateAt,
  nextReferenceMilestone,
  referenceBtAt,
  referenceReadout,
  referenceRorAt,
} from '../src/reference/curve';
import { parseRecordJson } from '../src/reference/importRecord';
import { mergeExtent } from '../src/chartScales';
import { DEFAULT_PREFS, parsePrefs } from '../src/prefs';

const sample = (seq: number, ms: number, bt: number | null, fault = false): Sample => ({
  v: 1,
  type: 'sample',
  boot_id: 'b',
  session_id: 's',
  seq,
  elapsed_ms: ms,
  bt,
  et: null,
  xt: null,
  ...(fault ? { faults: { bt: 'open' as const } } : {}),
});

const event = (seq: number, ms: number, name: MilestoneEvent): Event => ({
  v: 1,
  type: 'event',
  boot_id: 'b',
  session_id: 's',
  seq,
  elapsed_ms: ms,
  event: name,
  value: null,
  source: 'manual',
  request_id: null,
});

const record = (samples: Sample[], events: Event[], simulated = true): RoastRecord => ({
  schema: RECORD_SCHEMA_VERSION,
  id: 'r1',
  createdAt: '2026-01-01T00:00:00.000Z',
  title: '測試',
  notes: '',
  simulated,
  source: { bootId: 'b', sessionId: 's', model: null, firmware: null },
  samples,
  events,
});

/** 每秒一筆，BT 從 100 起每秒 +1；CHARGE 在 10 秒、FC_START 在 40 秒。 */
const linear = () =>
  record(
    Array.from({ length: 61 }, (_, i) => sample(i, i * 1000, 100 + i)),
    [event(100, 10_000, 'CHARGE'), event(101, 30_000, 'DRY_END'), event(102, 40_000, 'FC_START'), event(103, 55_000, 'DROP')],
  );

describe('buildReferenceCurve', () => {
  it('以 CHARGE 對齊：入豆前為負秒數，里程碑換算為距 CHARGE 秒數', () => {
    const c = buildReferenceCurve(linear());
    expect(c.alignment).toBe('charge');
    expect(c.t[0]).toBe(-10);
    expect(c.t.at(-1)).toBe(50);
    expect(c.markers).toEqual({ CHARGE: 0, DRY_END: 20, FC_START: 30, DROP: 45 });
    expect(c.simulated).toBe(true);
  });

  it('無 CHARGE 時以第一筆樣本為 0 並標示 first-sample', () => {
    const r = record([sample(0, 5000, 150), sample(1, 6000, 151)], [event(2, 7000, 'FC_START')]);
    const c = buildReferenceCurve(r);
    expect(c.alignment).toBe('first-sample');
    expect(c.t).toEqual([0, 1]);
    expect(c.markers.FC_START).toBe(2);
  });

  it('不修改原始紀錄；亂序樣本會排序後使用', () => {
    const r = record([sample(1, 2000, 102), sample(0, 1000, 101)], [event(2, 1000, 'CHARGE')]);
    const before = structuredClone(r);
    const c = buildReferenceCurve(r);
    expect(r).toEqual(before);
    expect(c.t).toEqual([0, 1]);
    expect(c.bt).toEqual([101, 102]);
  });

  it('參考 RoR 使用 roast-engine：線性升溫 1 °C/s ＝ 60 °C/min', () => {
    const c = buildReferenceCurve(linear(), { rorWindowMs: 10_000 });
    expect(c.ror[0]).toBeNull(); // 資料不足
    expect(referenceRorAt(c, 20)).toBeCloseTo(60, 6);
  });
});

describe('interpolateAt', () => {
  const t = [0, 1, 2, 3, 10, 11];
  it('於樣本之間線性內插、恰好落在樣本上回傳原值', () => {
    expect(interpolateAt(t, [0, 10, 20, 30, 100, 110], 1.5)).toBeCloseTo(15);
    expect(interpolateAt(t, [0, 10, 20, 30, 100, 110], 2)).toBe(20);
  });

  it('超出參考範圍回傳 null', () => {
    expect(interpolateAt(t, [0, 10, 20, 30, 100, 110], -0.1)).toBeNull();
    expect(interpolateAt(t, [0, 10, 20, 30, 100, 110], 11.5)).toBeNull();
    expect(interpolateAt([], [], 0)).toBeNull();
    expect(interpolateAt(t, [0, 10, 20, 30, 100, 110], Number.NaN)).toBeNull();
  });

  it('大缺口（兩側有效點相距超過 maxGapS）不內插', () => {
    // 3 → 10 秒相距 7 秒 > 5
    expect(interpolateAt(t, [0, 10, 20, 30, 100, 110], 6)).toBeNull();
    expect(interpolateAt(t, [0, 10, 20, 30, 100, 110], 6, 8)).toBeCloseTo(30 + (70 * 3) / 7);
  });

  it('缺值（null）不當 0：小缺口跨越內插，落在缺值樣本上也以兩側內插', () => {
    const v = [0, null, 20, 30, 100, 110];
    expect(interpolateAt(t, v, 1)).toBeCloseTo(10);
    expect(interpolateAt(t, v, 0.5)).toBeCloseTo(5);
  });

  it('連續缺值造成大缺口時回傳 null，而非 0', () => {
    const tt = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const v = [10, null, null, null, null, null, null, null, 90];
    expect(interpolateAt(tt, v, 4)).toBeNull();
    expect(interpolateAt(tt, [null, null, null], 1)).toBeNull();
  });

  it('一端為缺值且在範圍邊緣時回傳 null', () => {
    expect(interpolateAt([0, 1, 2], [null, 10, 20], 0.5)).toBeNull();
    expect(interpolateAt([0, 1, 2], [0, 10, null], 1.5)).toBeNull();
  });
});

describe('溫差與里程碑倒數', () => {
  const c = buildReferenceCurve(linear());

  it('deltaToReference：目前 BT − 參考 BT；任一缺值為 null', () => {
    // x = 5 秒 → 參考樣本 15 秒 → BT 115
    expect(referenceBtAt(c, 5)).toBe(115);
    expect(deltaToReference(118.5, c, 5)).toBeCloseTo(3.5);
    expect(deltaToReference(110, c, 5)).toBeCloseTo(-5);
    expect(deltaToReference(null, c, 5)).toBeNull();
    expect(deltaToReference(120, c, 999)).toBeNull();
  });

  it('故障期間參考 BT 為 null，比較回傳 null', () => {
    const samples = Array.from({ length: 30 }, (_, i) => (i >= 10 && i < 20 ? sample(i, i * 1000, null, true) : sample(i, i * 1000, 100 + i)));
    const r = buildReferenceCurve(record(samples, [event(99, 0, 'CHARGE')]));
    expect(referenceBtAt(r, 15)).toBeNull();
    expect(deltaToReference(150, r, 15)).toBeNull();
    expect(referenceBtAt(r, 25)).toBe(125);
  });

  it('nextReferenceMilestone：下一個參考里程碑與剩餘秒數；不含 CHARGE', () => {
    expect(nextReferenceMilestone(c, -5)).toEqual({ event: 'DRY_END', atS: 20, inS: 25 });
    expect(nextReferenceMilestone(c, 20)).toEqual({ event: 'FC_START', atS: 30, inS: 10 });
    expect(nextReferenceMilestone(c, 45)).toBeNull();
  });

  it('referenceReadout：未入豆、已下豆、超出範圍與正常狀態', () => {
    const live = { currentBt: 130, chargeMs: 60_000, nowMs: 80_000, dropMs: null };
    expect(referenceReadout(c, { ...live, chargeMs: null }).status).toBe('waiting-charge');
    expect(referenceReadout(c, { ...live, dropMs: 79_000 }).status).toBe('dropped');
    const ok = referenceReadout(c, live); // x = 20 → 參考 130
    expect(ok.status).toBe('ok');
    expect(ok.delta).toBeCloseTo(0);
    expect(ok.next?.event).toBe('FC_START');
    const out = referenceReadout(c, { ...live, nowMs: 60_000 + 52_000 }); // x = 52 > 50
    expect(out.status).toBe('no-value');
    expect(out.delta).toBeNull();
  });
});

describe('parseRecordJson', () => {
  it('接受合法 RoastRecord，保留 simulated 與原始樣本', () => {
    const r = linear();
    const p = parseRecordJson(JSON.stringify(r));
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.record).toEqual(r);
  });

  it('拒絕非 JSON、缺 simulated、樣本或事件不符 schema', () => {
    expect(parseRecordJson('{oops').ok).toBe(false);
    const r = linear() as unknown as Record<string, unknown>;
    const { simulated: _s, ...noSim } = r;
    expect(parseRecordJson(JSON.stringify(noSim))).toMatchObject({ ok: false, error: expect.stringContaining('simulated') });
    // 故障通道同時帶溫度值，違反協定
    const bad = { ...r, samples: [{ ...sample(0, 0, 100), faults: { bt: 'open' } }] };
    expect(parseRecordJson(JSON.stringify(bad))).toMatchObject({ ok: false, error: expect.stringContaining('samples[0]') });
    const badEv = { ...r, events: [{ ...event(0, 0, 'CHARGE'), event: 'BOOM' }] };
    expect(parseRecordJson(JSON.stringify(badEv))).toMatchObject({ ok: false, error: expect.stringContaining('events[0]') });
    expect(parseRecordJson(JSON.stringify({ ...r, schema: 2 })).ok).toBe(false);
    expect(parseRecordJson(JSON.stringify({ ...r, samples: [] })).ok).toBe(false);
  });

  it('模擬器產生的 fixture（模擬資料）可匯入並建立參考曲線', () => {
    const text = readFileSync(new URL('./fixtures/reference-sim.json', import.meta.url), 'utf8');
    const p = parseRecordJson(text);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.record.simulated).toBe(true);
    const c = buildReferenceCurve(p.record);
    expect(c.alignment).toBe('charge');
    expect(c.markers.FC_START).toBeGreaterThan(c.markers.DRY_END!);
    const fc = referenceBtAt(c, c.markers.FC_START!);
    expect(fc).not.toBeNull();
    expect(fc!).toBeGreaterThan(180);
  });
});

describe('與共用格式、偏好、刻度的整合', () => {
  it('可從 createMemoryStore 取回紀錄建立參考', async () => {
    const store = createMemoryStore([linear()]);
    const [s] = await store.list();
    const r = await store.get(s!.id);
    expect(buildReferenceCurve(r!).markers.FC_START).toBe(30);
  });

  it('prefs.referenceId：舊資料沒有欄位時為 null，合法字串保留', () => {
    expect(DEFAULT_PREFS.referenceId).toBeNull();
    expect(parsePrefs(JSON.stringify({ theme: 'dark' })).referenceId).toBeNull();
    expect(parsePrefs(JSON.stringify({ referenceId: 'abc' })).referenceId).toBe('abc');
    expect(parsePrefs(JSON.stringify({ referenceId: 42 })).referenceId).toBeNull();
  });

  it('mergeExtent：併入參考範圍；皆無時為 null', () => {
    expect(mergeExtent(null, null, null)).toEqual([null, null]);
    expect(mergeExtent(null, undefined, [-60, 700])).toEqual([-60, 700]);
    expect(mergeExtent(0, 120, [-60, 700])).toEqual([-60, 700]);
    expect(mergeExtent(0, 900, [-60, 700])).toEqual([-60, 900]);
    expect(mergeExtent(10, 20, null)).toEqual([10, 20]);
  });
});
