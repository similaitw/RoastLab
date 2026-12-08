import { describe, expect, it } from 'vitest';
import { smoothSeries, TemperatureSmoother } from '../src/smoothing';

describe('TemperatureSmoother 溫度平滑', () => {
  it('method=none 原樣回傳，null 保持 null', () => {
    const input = [100, 102.5, null, 105];
    expect(smoothSeries(input, { method: 'none' })).toEqual([100, 102.5, null, 105]);
  });

  it('EMA 正確遞推且遇到 null 回傳 null（不補值、不轉 0）', () => {
    const s = new TemperatureSmoother({ method: 'ema', alpha: 0.5 });
    expect(s.push(100)).toBeCloseTo(100, 6);
    expect(s.push(110)).toBeCloseTo(105, 6);
    expect(s.push(null)).toBeNull();
    expect(s.push(115)).toBeCloseTo(110, 6);
  });

  it('連續缺值達門檻時重設狀態，避免恢復後被舊溫度拉偏', () => {
    const s = new TemperatureSmoother({ method: 'ema', alpha: 0.2 }, 3);
    expect(s.push(100)).toBe(100);
    expect(s.push(null)).toBeNull();
    expect(s.push(null)).toBeNull();
    expect(s.push(null)).toBeNull();
    expect(s.push(180)).toBe(180);
  });

  it('SMA 依視窗點數平均，null 不計入且當下回傳 null', () => {
    const out = smoothSeries([10, 20, 30, 40, null, 50], { method: 'sma', windowPoints: 3 });
    expect(out[0]).toBeCloseTo(10, 6);
    expect(out[1]).toBeCloseTo(15, 6);
    expect(out[2]).toBeCloseTo(20, 6);
    expect(out[3]).toBeCloseTo(30, 6);
    expect(out[4]).toBeNull();
    expect(out[5]).toBeCloseTo(40, 6);
  });

  it('拒絕無效參數', () => {
    expect(() => new TemperatureSmoother({ method: 'ema', alpha: 0 })).toThrow(RangeError);
    expect(() => new TemperatureSmoother({ method: 'ema', alpha: 1.2 })).toThrow(RangeError);
    expect(() => new TemperatureSmoother({ method: 'sma', windowPoints: 0 })).toThrow(RangeError);
  });
});
