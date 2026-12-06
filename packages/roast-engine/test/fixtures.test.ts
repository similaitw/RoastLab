import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { computeMetrics, rorAt, type TimelineEvent } from '../src';

const load = (sub: string) => {
  const dir = fileURLToPath(new URL(`../fixtures/${sub}/`, import.meta.url));
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ file: f, data: JSON.parse(readFileSync(dir + f, 'utf8')) }));
};

describe('黃金向量：RoR', () => {
  for (const { file, data } of load('ror')) {
    it(`${file}：${data.description}`, () => {
      const points = (data.points as [number, number | null][]).map(([t_ms, value]) => ({ t_ms, value }));
      for (const q of data.queries as { t_ms: number; expected: number | null; tolerance: number }[]) {
        const actual = rorAt(points, q.t_ms, data.options);
        if (q.expected === null) expect(actual, `t=${q.t_ms}`).toBeNull();
        else expect(Math.abs(actual! - q.expected), `t=${q.t_ms} 得 ${actual}`).toBeLessThanOrEqual(q.tolerance);
      }
    });
  }
});

describe('黃金向量：烘焙指標', () => {
  for (const { file, data } of load('metrics')) {
    it(`${file}：${data.description}`, () => {
      const m = computeMetrics({ ...data.input, events: data.input.events as TimelineEvent[] });
      const { eventTimes, dtrPct, ...rest } = data.expected;
      expect(m).toMatchObject(rest);
      expect(m.eventTimes).toEqual(eventTimes);
      if (dtrPct === null) expect(m.dtrPct).toBeNull();
      else expect(m.dtrPct).toBeCloseTo(dtrPct, 9);
    });
  }
});
