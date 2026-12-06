import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyEvent,
  computeMetrics,
  initialTimeline,
  replay,
  RoRCalculator,
  rorAt,
  startMonitor,
  suggestTurningPoint,
  type RoastTimeline,
  type TimelineEvent,
} from '../src';

const ev = (event: TimelineEvent['event'], elapsed_ms: number, value: number | null = null): TimelineEvent => ({
  event,
  elapsed_ms,
  value,
});

function run(events: TimelineEvent[]): RoastTimeline {
  let t = (startMonitor(initialTimeline()) as { ok: true; timeline: RoastTimeline }).timeline;
  for (const e of events) {
    const r = applyEvent(t, e);
    if (!r.ok) throw new Error(r.reason);
    t = r.timeline;
  }
  return t;
}

describe('RoR', () => {
  it('視窗超出 5–60 秒拒絕', () => {
    expect(() => rorAt([], 0, { windowMs: 4_000 })).toThrow(RangeError);
    expect(() => rorAt([], 0, { windowMs: 61_000 })).toThrow(RangeError);
  });

  it('全部為 null 時回傳 null，不回傳 0', () => {
    const pts = Array.from({ length: 40 }, (_, i) => ({ t_ms: i * 500, value: null }));
    expect(rorAt(pts, 19_500)).toBeNull();
  });

  it('即時計算與批次計算一致', () => {
    fc.assert(
      fc.property(fc.array(fc.option(fc.double({ min: 0, max: 300, noNaN: true }), { nil: null }), { minLength: 1, maxLength: 120 }), (values) => {
        const calc = new RoRCalculator();
        const pts = values.map((value, i) => ({ t_ms: i * 500, value }));
        pts.forEach((p, i) => {
          const live = calc.push(p.t_ms, p.value);
          const batch = rorAt(pts.slice(0, i + 1), p.t_ms);
          if (batch === null) expect(live).toBeNull();
          else expect(live).toBeCloseTo(batch, 6);
        });
      }),
    );
  });

  it('即時計算拒絕時間倒退', () => {
    const calc = new RoRCalculator();
    calc.push(1000, 100);
    expect(() => calc.push(500, 100)).toThrow(RangeError);
  });
});

describe('狀態機', () => {
  it('完整流程狀態轉換', () => {
    const t = run([ev('CHARGE', 0), ev('TP', 60_000), ev('FC_START', 480_000), ev('DROP', 600_000)]);
    expect(t.state).toBe('COOLING');
    expect(run([ev('CHARGE', 0), ev('DROP', 600_000), ev('COOL_END', 840_000)]).state).toBe('DONE');
  });

  it('IDLE 不可直接 CHARGE，需先開始監測', () => {
    const r = applyEvent(initialTimeline(), ev('CHARGE', 0));
    expect(r.ok).toBe(false);
  });

  it('里程碑不可重複；修正需走衍生版本', () => {
    const t = run([ev('CHARGE', 0), ev('FC_START', 1000)]);
    const r = applyEvent(t, ev('FC_START', 2000));
    expect(r).toMatchObject({ ok: false });
  });

  it('前置事件與時間順序檢查', () => {
    const t = run([ev('CHARGE', 10_000)]);
    expect(applyEvent(t, ev('FC_END', 20_000)).ok).toBe(false);
    expect(applyEvent(t, ev('TP', 5_000)).ok).toBe(false);
    const fc = run([ev('CHARGE', 0), ev('FC_START', 500_000)]);
    expect(applyEvent(fc, ev('DRY_END', 520_000)).ok).toBe(false);
  });

  it('火力風門轉速需要數值，DONE 後不可紀錄', () => {
    const t = run([ev('CHARGE', 0)]);
    expect(applyEvent(t, ev('POWER', 1000, null)).ok).toBe(false);
    expect(applyEvent(t, ev('POWER', 1000, 70)).ok).toBe(true);
    const done = run([ev('CHARGE', 0), ev('DROP', 1), ev('COOL_END', 2)]);
    expect(applyEvent(done, ev('AIRFLOW', 3, 2)).ok).toBe(false);
  });

  it('replay 依時間排序驗證編輯後事件', () => {
    const r = replay([ev('DROP', 600_000), ev('CHARGE', 0), ev('FC_START', 480_000)]);
    expect(r).toMatchObject({ ok: true, timeline: { state: 'COOLING' } });
    expect(replay([ev('FC_END', 10), ev('CHARGE', 0)]).ok).toBe(false);
  });
});

describe('指標', () => {
  it('事件溫度取最近有效 BT，找不到為 null', () => {
    const bt = [
      { t_ms: 0, value: 200 },
      { t_ms: 500, value: null },
      { t_ms: 1000, value: 150 },
    ];
    const m = computeMetrics({ events: [ev('CHARGE', 400), ev('DROP', 9_000)], bt });
    expect(m.eventBt.CHARGE).toBe(200);
    expect(m.eventBt.DROP).toBeNull();
  });

  it('熟豆重大於生豆重時失重率為未知', () => {
    expect(computeMetrics({ events: [], greenWeightG: 100, roastedWeightG: 120 }).weightLossPct).toBeNull();
  });
});

describe('回溫點建議', () => {
  it('找到最低點並確認回升', () => {
    const bt = Array.from({ length: 200 }, (_, i) => {
      const t = i * 500;
      return { t_ms: t, value: t < 60_000 ? 200 - t / 600 : 100 + (t - 60_000) / 1000 };
    });
    expect(suggestTurningPoint(bt, 0)).toEqual({ t_ms: 60_000, value: 100 });
  });

  it('尚未回升時不建議', () => {
    const bt = Array.from({ length: 20 }, (_, i) => ({ t_ms: i * 500, value: 200 - i }));
    expect(suggestTurningPoint(bt, 0)).toBeNull();
  });
});
