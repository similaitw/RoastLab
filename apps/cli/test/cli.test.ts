import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run } from '../src/main.ts';

async function cli(argv: string[], stdinText = ''): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await run(argv, {
    stdin: (async function* () {
      if (stdinText) yield stdinText;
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

describe('roastlab CLI', () => {
  it('help', async () => {
    const r = await cli(['help']);
    assert.equal(r.code, 0);
    assert.match(r.out, /roastlab simulate/);
  });

  it('simulate → validate 通過，並標示模擬資料', async () => {
    const sim = await cli(['simulate', '--seed', '5']);
    assert.equal(sim.code, 0);
    const v = await cli(['validate'], sim.out);
    assert.equal(v.code, 0, v.err);
    assert.match(v.out, /模擬資料（非實測）/);
  });

  it('simulate → analyze 回報事件、DTR 與 RoR', async () => {
    const sim = await cli(['simulate']);
    const a = await cli(['analyze', '--json'], sim.out);
    assert.equal(a.code, 0);
    const report = JSON.parse(a.out);
    const stream = report.streams[0];
    assert.equal(report.source, '模擬資料（非實測）');
    assert.ok(stream.phases.dtr > 0 && stream.phases.dtr < 1);
    assert.ok(stream.events.every((e: { accepted: boolean }) => e.accepted));
    assert.equal(stream.ror.window_s, 15);
  });

  it('無事件時階段與 DTR 為未知', async () => {
    const sim = await cli(['simulate', '--no-events', '--max', '120']);
    const a = await cli(['analyze'], sim.out);
    assert.match(a.out, /DTR 未知/);
  });

  it('--strict 時缺口使 validate 失敗', async () => {
    const sim = await cli(['simulate', '--drop-rate', '0.1', '--max', '60', '--no-events']);
    assert.equal((await cli(['validate'], sim.out)).code, 0);
    const strict = await cli(['validate', '--strict'], sim.out);
    assert.equal(strict.code, 1);
    assert.match(strict.err, /缺口/);
  });

  it('衝突與無效行使 validate 失敗', async () => {
    const line = (bt: number) => JSON.stringify({ v: 1, type: 'sample', session_id: 's', boot_id: 'b', seq: 0, elapsed_ms: 0, bt, et: null, xt: null });
    const r = await cli(['validate'], `${line(100)}\n${line(101)}\nnot json\n`);
    assert.equal(r.code, 1);
    assert.match(r.err, /衝突/);
    assert.match(r.err, /第 3 行/);
  });

  it('export csv 無效值輸出空白，不輸出 0', async () => {
    const sim = await cli(['simulate', '--fault', 'bt:open@0-5', '--max', '30', '--no-events']);
    const csv = await cli(['export', 'csv'], sim.out);
    const rows = csv.out.trim().split('\n');
    assert.equal(rows[0]!.split(',')[4], 'bt');
    const first = rows[1]!.split(',');
    assert.equal(first[4], '');
    assert.equal(first[9], 'open');
  });

  it('用法錯誤回傳 2', async () => {
    assert.equal((await cli(['nope'])).code, 2);
    assert.equal((await cli(['simulate', '--fault', 'zz'])).code, 2);
    assert.equal((await cli(['analyze', '--window', '3'])).code, 2);
    assert.equal((await cli(['simulate', '--unknown'])).code, 2);
  });
});
