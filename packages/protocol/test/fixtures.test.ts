import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encodeLine, decodeLine, parseMessage } from '../src';

const dir = (sub: string) => fileURLToPath(new URL(`../fixtures/${sub}/`, import.meta.url));
const load = (sub: string) =>
  readdirSync(dir(sub))
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ file: f, data: JSON.parse(readFileSync(dir(sub) + f, 'utf8')) }));

describe('黃金範例：合法訊息', () => {
  for (const { file, data } of load('valid')) {
    it(`${file}：${data.description}`, () => {
      const r = parseMessage(data.message);
      expect(r.ok, JSON.stringify(r)).toBe(true);
      // NDJSON 來回編解碼不失真
      const line = encodeLine(data.message);
      expect(line.endsWith('\n')).toBe(true);
      expect(decodeLine(line.trimEnd())).toEqual(r);
    });
  }
});

describe('黃金範例：非法訊息', () => {
  for (const { file, data } of load('invalid')) {
    it(`${file}：${data.description}`, () => {
      const r = parseMessage(data.input);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe(data.expect);
    });
  }
});
