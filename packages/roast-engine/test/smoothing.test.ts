import { describe, expect, it } from 'vitest';
import { smoothSeries, TemperatureSmoother } from '../src/smoothing';

const at500 = (values: (number | null)[]) => values.map((value, i) => ({ t_ms: i * 500, value }));

describe('TemperatureSmoother 溫度平滑（以秒為視窗）', () => {
  it('method=none 原樣回傳，null 保持 null', () => {
    expect(smoothSeries(at500([100, 102.5, null, 105]), { method: 'none' })).toEqual([100, 102.5, null, 105]);
  });

  it('預設為 EMA、3 秒視窗', () => {
    const s = new TemperatureSmoother();
    expect(s.push(0, 100)).toBe(100);
    // τ = 1.5 s，dt = 0.5 s → a = 1 − e^(−1/3)
    const a = 1 - Math.exp(-1 / 3);
    expect(s.push(500, 110)).toBeCloseTo(100 + a * 10, 9);
  });

  it('EMA 依實際時間間隔換算係數：不均勻取樣與均勻取樣在同一時間點結果一致', () => {
    const uniform = new TemperatureSmoother({ method: 'ema', windowS: 3 });
    uniform.push(0, 100);
    uniform.push(500, 100);
    const u = uniform.push(1000, 100);
    const jumpy = new TemperatureSmoother({ method: 'ema', windowS: 3 });
    jumpy.push(0, 100);
    expect(jumpy.push(1000, 100)).toBeCloseTo(u!, 9);
    // 間隔加倍時對新值的權重較大
    const a1 = new TemperatureSmoother({ method: 'ema', windowS: 3 });
    a1.push(0, 0);
    const short = a1.push(500, 10)!;
    const a2 = new TemperatureSmoother({ method: 'ema', windowS: 3 });
    a2.push(0, 0);
    const long = a2.push(1000, 10)!;
    expect(long).toBeGreaterThan(short);
  });

  it('EMA 遇 null 回傳 null，不補值、不轉 0', () => {
    const s = new TemperatureSmoother({ method: 'ema', windowS: 3 });
    expect(s.push(0, 100)).toBe(100);
    expect(s.push(500, null)).toBeNull();
    const v = s.push(1000, 100);
    expect(v).toBe(100);
  });

  it('缺值超過一個視窗後重設，避免恢復後被斷線前的舊溫度拉偏', () => {
    const s = new TemperatureSmoother({ method: 'ema', windowS: 3 });
    s.push(0, 100);
    s.push(1000, null);
    s.push(2000, null);
    expect(s.push(4000, 180)).toBe(180);
  });

  it('SMA 取最近 3 秒內的有效值平均（不是固定點數）', () => {
    // 500ms 取樣：3 秒視窗 = 最近 6 筆
    const out = smoothSeries(at500([10, 20, 30, 40, 50, 60, 70]), { method: 'sma', windowS: 3 });
    expect(out[0]).toBeCloseTo(10, 9);
    expect(out[5]).toBeCloseTo(35, 9); // 10..60
    expect(out[6]).toBeCloseTo(45, 9); // 20..70
    // 取樣變慢（1 秒）時視窗只含 3 筆
    const slow = smoothSeries(
      [0, 1000, 2000, 3000].map((t, i) => ({ t_ms: t, value: (i + 1) * 10 })),
      { method: 'sma', windowS: 3 },
    );
    expect(slow[3]).toBeCloseTo(30, 9); // 20,30,40
  });

  it('中位數濾掉單點突波', () => {
    const out = smoothSeries(at500([100, 100.25, 100, 180, 100.25, 100]), { method: 'median', windowS: 3 });
    expect(out[3]).toBeCloseTo(100.125, 9);
    expect(out[5]).toBeCloseTo(100.125, 9);
  });

  it('因果：結果只依賴目前與過去的值', () => {
    const a = smoothSeries(at500([1, 2, 3, 4, 5]), { method: 'sma', windowS: 3 });
    const b = smoothSeries(at500([1, 2, 3, 4, 5, 999, 999]), { method: 'sma', windowS: 3 });
    expect(b.slice(0, 5)).toEqual(a);
  });

  it('拒絕無效參數', () => {
    expect(() => new TemperatureSmoother({ method: 'ema', windowS: 0 })).toThrow(RangeError);
    expect(() => new TemperatureSmoother({ method: 'sma', windowS: 31 })).toThrow(RangeError);
    expect(() => new TemperatureSmoother({ method: 'bogus' as never })).toThrow(RangeError);
  });
});
