import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyEvent, computeRor, initialProgress, phaseMetrics, startPreheat, suggestTurningPoint, type RoastProgress } from '../src/index.ts';

const series = (n: number, f: (tS: number) => number | null, stepMs = 500) =>
  Array.from({ length: n }, (_, i) => ({ elapsed_ms: i * stepMs, value: f((i * stepMs) / 1000) }));

describe('computeRor', () => {
  it('固定溫度 RoR 為 0', () => {
    const r = computeRor(series(100, () => 150));
    assert.equal(r.at(-1), 0);
  });

  it('線性升溫符合已知斜率（10 °C/min）', () => {
    const r = computeRor(series(200, (t) => 100 + t / 6));
    assert.ok(Math.abs(r.at(-1)! - 10) < 1e-9);
  });

  it('資料不足視窗一半時為 null，而非 0', () => {
    const r = computeRor(series(10, (t) => 100 + t));
    assert.equal(r[0], null);
    assert.equal(r[9], null); // 4.5 秒 < 15 秒的一半
  });

  it('缺樣不造假：null 點 RoR 為 null，周邊僅用有效點', () => {
    const s = series(100, (t) => (t >= 30 && t < 32 ? null : 100 + t / 6));
    const r = computeRor(s);
    assert.equal(r[60], null);
    assert.ok(Math.abs(r[70]! - 10) < 1e-9);
  });

  it('整段無效時全部為 null', () => {
    assert.ok(computeRor(series(60, () => null)).every((x) => x === null));
  });

  it('視窗限制 5–60 秒', () => {
    assert.throws(() => computeRor([], { windowS: 4 }), RangeError);
    assert.throws(() => computeRor([], { windowS: 61 }), RangeError);
    assert.doesNotThrow(() => computeRor([], { windowS: 5 }));
  });
});

describe('狀態機', () => {
  const run = (events: Array<[Parameters<typeof applyEvent>[1], number]>): RoastProgress => {
    const s = startPreheat(initialProgress());
    assert.ok(s.ok);
    let p = s.progress;
    for (const [e, t] of events) {
      const r = applyEvent(p, e, t);
      assert.ok(r.ok, r.ok ? '' : r.reason);
      p = r.progress;
    }
    return p;
  };

  it('完整流程 preheat → roasting → cooling → done', () => {
    const p = run([['CHARGE', 0], ['TP', 60], ['DRY_END', 240], ['FC_START', 480], ['DROP', 600], ['COOL_END', 840]]);
    assert.equal(p.state, 'done');
  });

  it('拒絕重複事件、順序錯誤與未入豆的事件', () => {
    const p = run([['CHARGE', 0]]);
    assert.equal(applyEvent(p, 'CHARGE', 10).ok, false);
    assert.equal(applyEvent(p, 'FC_END', 10).ok, false);
    assert.equal(applyEvent(initialProgress('preheat'), 'FC_START', 10).ok, false);
    assert.equal(applyEvent(p, 'TP', -5).ok, false);
  });

  it('下豆後不可記錄烘焙中事件', () => {
    const p = run([['CHARGE', 0], ['DROP', 600]]);
    assert.equal(applyEvent(p, 'FC_START', 610).ok, false);
  });
});

describe('phaseMetrics', () => {
  it('計算階段時間與 DTR', () => {
    const m = phaseMetrics({ CHARGE: 0, DRY_END: 240_000, FC_START: 480_000, DROP: 600_000 });
    assert.equal(m.drying_ms, 240_000);
    assert.equal(m.maillard_ms, 240_000);
    assert.equal(m.development_ms, 120_000);
    assert.equal(m.dtr, 0.2);
  });

  it('缺少事件時為未知（null），不捏造', () => {
    const m = phaseMetrics({ CHARGE: 0, DROP: 600_000 });
    assert.equal(m.total_ms, 600_000);
    assert.equal(m.development_ms, null);
    assert.equal(m.dtr, null);
    assert.equal(m.drying_ms, null);
  });
});

describe('suggestTurningPoint', () => {
  it('找到入豆後最低點並需回升確認', () => {
    const bt = series(200, (t) => (t < 10 ? 200 : 200 - 2 * Math.min(t - 10, 50) + 1.5 * Math.max(0, t - 60)));
    const tp = suggestTurningPoint(bt, 10_000);
    assert.equal(tp?.elapsed_ms, 60_000);
    assert.equal(tp?.bt, 100);
  });

  it('尚未回升時不回報', () => {
    const bt = series(40, (t) => 200 - t);
    assert.equal(suggestTurningPoint(bt, 0), null);
  });
});
