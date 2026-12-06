import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RecordDeduper, SequenceTracker } from '../src';

describe('SequenceTracker', () => {
  it('去重並找出缺口', () => {
    const t = new SequenceTracker();
    for (const s of [0, 1, 2, 5, 6, 2, 9]) t.accept(s);
    expect(t.accept(5)).toBe('duplicate');
    expect(t.afterSeq).toBe(2);
    expect(t.gaps()).toEqual([
      [3, 4],
      [7, 8],
    ]);
  });

  it('補傳後連續前進', () => {
    const t = new SequenceTracker();
    [0, 3].forEach((s) => t.accept(s));
    [1, 2].forEach((s) => t.accept(s));
    expect(t.afterSeq).toBe(3);
    expect(t.gaps()).toEqual([]);
  });

  it('裝置確認遺失的區間不再是缺口，但保留紀錄', () => {
    const t = new SequenceTracker();
    [0, 1, 6].forEach((s) => t.accept(s));
    t.markLost([[2, 4]]);
    expect(t.afterSeq).toBe(4);
    expect(t.gaps()).toEqual([[5, 5]]);
    expect(t.lostRanges()).toEqual([[2, 4]]);
  });

  it('拒絕無效序號', () => {
    expect(() => new SequenceTracker().accept(-1)).toThrow(RangeError);
    expect(() => new SequenceTracker().accept(1.5)).toThrow(RangeError);
  });

  it('屬性：任意重送與亂序後，新筆數等於不重複序號數，afterSeq 為最長連續前綴', () => {
    fc.assert(
      fc.property(fc.array(fc.nat(200), { maxLength: 400 }), (seqs) => {
        const t = new SequenceTracker();
        const fresh = seqs.filter((s) => t.accept(s) === 'new').length;
        const unique = new Set(seqs);
        expect(fresh).toBe(unique.size);
        let prefix = -1;
        while (unique.has(prefix + 1)) prefix++;
        expect(t.afterSeq).toBe(prefix);
        for (const [a, b] of t.gaps()) for (let s = a; s <= b; s++) expect(unique.has(s)).toBe(false);
      }),
    );
  });
});

describe('RecordDeduper', () => {
  it('不同 boot 或 session 的相同序號各自獨立', () => {
    const d = new RecordDeduper();
    const rec = (boot_id: string, session_id: string, seq: number) =>
      ({ v: 1, type: 'sample', boot_id, session_id, seq, elapsed_ms: 0, bt: null, et: null, xt: null }) as const;
    expect(d.accept(rec('b1', 's1', 0))).toBe(true);
    expect(d.accept(rec('b1', 's1', 0))).toBe(false);
    expect(d.accept(rec('b2', 's1', 0))).toBe(true);
    expect(d.accept(rec('b1', 's2', 0))).toBe(true);
  });
});
