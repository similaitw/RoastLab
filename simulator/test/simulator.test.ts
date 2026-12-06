import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SequenceTracker, validateMessage, type Message, type SampleMessage } from '../../packages/protocol/src/index.ts';
import { simulate } from '../src/simulator.ts';

const all = (opts: Parameters<typeof simulate>[0] = {}): Message[] => [...simulate(opts)];

describe('simulator', () => {
  it('相同 seed 輸出完全一致（確定性）', () => {
    assert.deepEqual(all({ seed: 42, dropRate: 0.05 }), all({ seed: 42, dropRate: 0.05 }));
    assert.notDeepEqual(all({ seed: 1 }), all({ seed: 2 }));
  });

  it('所有訊息通過協定驗證，hello 標示 source=simulator', () => {
    const msgs = all({ faults: [{ channel: 'xt', code: 'open', startS: 10, endS: 20 }] });
    for (const m of msgs) assert.ok(validateMessage(m).ok, JSON.stringify(m));
    assert.equal(msgs[0]!.type, 'hello');
    assert.equal(msgs[0]!.type === 'hello' && msgs[0]!.source, 'simulator');
  });

  it('預設流程產生依序事件並以 DROP 結束', () => {
    const events = all().flatMap((m) => (m.type === 'event' ? [m.event] : []));
    assert.deepEqual(events, ['CHARGE', 'TP', 'DRY_END', 'FC_START', 'FC_END', 'DROP']);
  });

  it('故障區間輸出 null 與故障碼，不影響其他通道', () => {
    const samples = all({ faults: [{ channel: 'xt', code: 'open', startS: 10, endS: 20 }] }).filter((m): m is SampleMessage => m.type === 'sample');
    const inWin = samples.filter((s) => s.elapsed_ms >= 10_000 && s.elapsed_ms < 20_000);
    assert.equal(inWin.length, 20);
    for (const s of inWin) {
      assert.equal(s.xt, null);
      assert.equal(s.faults?.xt, 'open');
      assert.equal(typeof s.bt, 'number');
      assert.equal(typeof s.et, 'number');
    }
  });

  it('XT（MAX6675）拒絕短路故障', () => {
    assert.throws(() => all({ faults: [{ channel: 'xt', code: 'short_gnd', startS: 1, endS: 2 }] }), RangeError);
  });

  it('遺失產生缺口、重送可被去重', () => {
    const t = new SequenceTracker();
    for (const m of all({ seed: 3, dropRate: 0.05, duplicateRate: 0.05 })) {
      if (m.type === 'sample' || m.type === 'event') t.accept(m);
    }
    assert.ok(t.duplicates > 0);
    assert.ok(t.gaps('sim-session', 'sim-boot-1').length > 0);
    assert.equal(t.conflicts, 0);
  });

  it('未達下豆溫度時於最長時間結束', () => {
    const msgs = all({ dropC: 260, maxDurationS: 120 });
    const last = msgs.at(-1)!;
    assert.ok(last.type === 'sample' || last.type === 'event');
    assert.ok((last as SampleMessage).elapsed_ms <= 120_000);
  });
});
