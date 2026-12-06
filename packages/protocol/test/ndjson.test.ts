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
