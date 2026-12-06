import { describe, expect, it } from 'vitest';
import { encodeLine } from '@roastlab/protocol';
import { runDemo, VirtualDevice, type Fault } from '@roastlab/simulator';
import { CSV_HEADER, run } from '../src/main';

const demo = (faults: Fault[] = []) => {
  const device = new VirtualDevice({ seed: 1, faults });
  return runDemo(device).map(encodeLine).join('');
};

async function cli(argv: string[], stdinText = '') {
  let out = '';
  let err = '';
  const code = await run(argv, {
    stdin: (async function* () {
      // 以位元組小片段餵入，模擬 USB Serial 分段
      const bytes = new TextEncoder().encode(stdinText);
      for (let i = 0; i < bytes.length; i += 4096) yield bytes.slice(i, i + 4096);
    })(),
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
  });
  return { code, out, err };
}

const sampleLine = (seq: number, bt: number | null) =>
  JSON.stringify({ v: 1, type: 'sample', boot_id: 'b', session_id: 's', seq, elapsed_ms: seq * 500, bt, et: null, xt: null });

describe('roastlab CLI', () => {
  it('help 與 pnpm 傳入的 --', async () => {
    const r = await cli(['--', 'help']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('roastlab validate');
  });

  it('模擬示範批次通過 validate，並標示模擬資料', async () => {
    const r = await cli(['validate'], demo());
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('模擬資料（非實測）');
  });

  it('analyze --json 回報事件、DTR、RoR', async () => {
    const r = await cli(['analyze', '--json'], demo());
    expect(r.code).toBe(0);
    const report = JSON.parse(r.out);
    const s = report.streams[0];
    expect(s.events.every((e: { accepted: boolean }) => e.accepted)).toBe(true);
    expect(s.metrics.dtrPct).toBeGreaterThan(0);
    expect(s.metrics.dtrPct).toBeLessThan(100);
    expect(s.ror.window_ms).toBe(15_000);
    expect(s.finalState).toBe('DONE');
  });

  it('傳輸中斷產生缺口；--strict 時 validate 失敗', async () => {
    const text = demo([{ kind: 'transport_drop', from_ms: 120_000, to_ms: 150_000 }]);
    expect((await cli(['validate'], text)).code).toBe(0);
    const strict = await cli(['validate', '--strict'], text);
    expect(strict.code).toBe(1);
    expect(strict.err).toContain('缺口');
  });

  it('同序號不同內容判為衝突，保留先收到者', async () => {
    const r = await cli(['validate'], `${sampleLine(0, 100)}\n${sampleLine(0, 101)}\n${sampleLine(0, 100)}\nnot json\n`);
    expect(r.code).toBe(1);
    expect(r.err).toContain('第 2 行：衝突');
    expect(r.err).toContain('第 4 行');
    expect(r.out).toContain('重複 1');
  });

  it('缺少事件時階段與 DTR 為未知', async () => {
    const r = await cli(['analyze'], `${sampleLine(0, 100)}\n${sampleLine(1, 101)}`);
    expect(r.out).toContain('DTR 未知');
    expect(r.out).toContain('來源未知');
  });

  it('export csv：無效值為空白，故障碼照實輸出', async () => {
    const text = demo([{ kind: 'sensor', channel: 'xt', fault: 'open', from_ms: 0, to_ms: 5_000 }]);
    const r = await cli(['export', 'csv'], text);
    const rows = r.out.trim().split('\n');
    expect(rows[0]).toBe(CSV_HEADER.join(','));
    const first = rows[1]!.split(',');
    expect(first[CSV_HEADER.indexOf('xt')]).toBe('');
    expect(first[CSV_HEADER.indexOf('fault_xt')]).toBe('open');
  });

  it('用法錯誤回傳 2', async () => {
    expect((await cli(['nope'])).code).toBe(2);
    expect((await cli(['analyze', '--window', '3'])).code).toBe(2);
    expect((await cli(['validate', '--unknown'])).code).toBe(2);
    expect((await cli(['export', 'xml'])).code).toBe(2);
  });
});
