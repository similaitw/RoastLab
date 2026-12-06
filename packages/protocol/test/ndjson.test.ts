import { describe, expect, it } from 'vitest';
import { NdjsonDecoder } from '../src';

const sample = (seq: number) =>
  JSON.stringify({ v: 1, type: 'sample', session_id: 's', boot_id: 'b', seq, elapsed_ms: seq * 500, bt: 100, et: 200, xt: null });

describe('NdjsonDecoder', () => {
  it('處理任意切分的片段與 CRLF', () => {
    const text = `${sample(0)}\r\n${sample(1)}\n`;
    const d = new NdjsonDecoder();
    const out = [...text].flatMap((ch) => d.push(ch));
    expect(out.map((r) => r.ok && r.message.type === 'sample' && r.message.seq)).toEqual([0, 1]);
  });

  it('壞行回報錯誤但不中斷後續', () => {
    const d = new NdjsonDecoder();
    const out = d.push(`{broken\n\n${sample(2)}\n`);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ ok: false, code: 'invalid_json' });
    expect(out[1]?.ok).toBe(true);
  });

  it('超長未結束的行會被丟棄並回報', () => {
    const d = new NdjsonDecoder(10);
    expect(d.push('x'.repeat(11))).toMatchObject([{ ok: false, code: 'invalid_json' }]);
    expect(d.push(`${sample(3)}\n`)[0]?.ok).toBe(true);
  });
});

describe('NdjsonDecoder 位元組輸入與行號', () => {
  it('多位元組 UTF-8 字元被切斷時仍正確重組', () => {
    const d = new NdjsonDecoder();
    const bytes = new TextEncoder().encode(`{"note":"咖啡"}\n${sample(5)}\n`);
    // 「咖」為 3 位元組，從中間切開
    const out = [...d.push(bytes.slice(0, 11)), ...d.push(bytes.slice(11))];
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ ok: false, code: 'invalid_message' });
    expect(out[1]?.ok).toBe(true);
  });

  it('pushNumbered 回報原始行號（含空白行）', () => {
    const d = new NdjsonDecoder();
    const out = d.pushNumbered(`${sample(0)}\n\n{bad\n`);
    expect(out.map((l) => l.line)).toEqual([1, 3]);
    expect(out[1]?.result).toMatchObject({ ok: false, code: 'invalid_json' });
  });

  it('end() 處理沒有結尾換行的最後一行', () => {
    const d = new NdjsonDecoder();
    expect(d.push(sample(7))).toEqual([]);
    const last = d.end();
    expect(last).toHaveLength(1);
    expect(last[0]?.line).toBe(1);
    expect(last[0]?.result.ok).toBe(true);
    expect(d.end()).toEqual([]);
  });
});
