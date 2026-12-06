import { describe, expect, it } from 'vitest';
import { EMPTY_TEMP_RANGE, EMPTY_X_RANGE, MIN_TEMP_SPAN, MIN_X_SPAN, scaleUsable, tempRange, xRange } from '../src/chartScales';

describe('圖表刻度範圍', () => {
  it('沒有資料時使用預設範圍，座標軸不消失', () => {
    expect(xRange(null, null)).toEqual(EMPTY_X_RANGE);
    expect(xRange(undefined, undefined)).toEqual(EMPTY_X_RANGE);
    expect(tempRange(null, null)).toEqual(EMPTY_TEMP_RANGE);
    expect(tempRange(Number.NaN, 200)).toEqual(EMPTY_TEMP_RANGE);
  });

  it('只有一個點時仍有最小跨度', () => {
    expect(xRange(12, 12)).toEqual([12, 12 + MIN_X_SPAN]);
    const [lo, hi] = tempRange(190, 190);
    expect(hi - lo).toBeGreaterThanOrEqual(MIN_TEMP_SPAN);
    expect(lo).toBeLessThan(190);
    expect(hi).toBeGreaterThan(190);
  });

  it('一般資料包含全部數值並留邊界', () => {
    expect(xRange(0, 600)).toEqual([0, 600]);
    const [lo, hi] = tempRange(95, 212);
    expect(lo).toBeLessThan(95);
    expect(hi).toBeGreaterThan(212);
    expect(lo % 5).toBe(0);
    expect(hi % 5).toBe(0);
  });

  it('判斷刻度是否可用', () => {
    expect(scaleUsable(0, 10)).toBe(true);
    expect(scaleUsable(null, 10)).toBe(false);
    expect(scaleUsable(5, 5)).toBe(false);
    expect(scaleUsable(Number.POSITIVE_INFINITY, 1)).toBe(false);
  });
});
