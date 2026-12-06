import { createReadStream } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { CHANNELS, FAULT_CODES, encodeLine, type Channel, type FaultCode, type Message } from '../../../packages/protocol/src/index.ts';
import { computeRor, ROR_WINDOW_DEFAULT_S, assertWindow } from '../../../packages/roast-engine/src/index.ts';
import { DEFAULT_SIM_OPTIONS, simulate, type FaultWindow, type SimOptions } from '../../../simulator/src/simulator.ts';
import { analyzeStream, formatReport } from './analyze.ts';
import { dataSourceLabel, ingest, splitStream } from './ingest.ts';

export interface Io {
  stdin: AsyncIterable<string | Uint8Array>;
  stdout: (s: string) => void | Promise<void>;
  stderr: (s: string) => void;
}

export class UsageError extends Error {}

export const HELP = `RoastLab CLI（開發工具；僅監測與分析，不控制加熱）

用法：
  roastlab simulate [選項]            輸出模擬 NDJSON（標示 source=simulator，非實測）
  roastlab validate [檔案|-] [--strict]
                                      驗證協定訊息、序號重複/衝突/缺口
  roastlab analyze  [檔案|-] [--window 秒] [--json]
                                      事件、階段時間、DTR、RoR 摘要
  roastlab export csv [檔案|-] [--window 秒]
                                      每筆樣本含 RoR 的 CSV（無效值為空白）
  roastlab help

simulate 選項：
  --seed N            亂數種子（預設 ${DEFAULT_SIM_OPTIONS.seed}）
  --interval 毫秒      取樣間隔（預設 ${DEFAULT_SIM_OPTIONS.intervalMs}）
  --preheat 秒         預熱監測時間後入豆（預設 ${DEFAULT_SIM_OPTIONS.preheatS}）
  --drop 溫度          下豆 BT（預設 ${DEFAULT_SIM_OPTIONS.dropC}）
  --post-drop 秒       下豆後繼續輸出（預設 ${DEFAULT_SIM_OPTIONS.postDropS}）
  --max 秒             最長模擬時間（預設 ${DEFAULT_SIM_OPTIONS.maxDurationS}）
  --no-events         不自動記錄事件
  --fault 通道:故障@起-迄   故障注入，可重複；例 xt:open@120-180
                      故障碼：${FAULT_CODES.join(', ')}（XT/MAX6675 僅 open、read_error）
  --drop-rate 比例     樣本遺失率 0～1（序號照常遞增）
  --dup-rate 比例      樣本重送率 0～1
  --session ID / --boot ID
  --realtime          依取樣間隔即時輸出

讀取檔案時以「-」或省略代表標準輸入。
結束碼：0 正常；1 資料錯誤；2 用法錯誤。`;

function num(name: string, raw: string | undefined, min: number, max: number): number | undefined {
  if (raw === undefined) return undefined;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) throw new UsageError(`--${name} 須為 ${min}～${max} 的數值，收到 ${raw}`);
  return v;
}

export function parseFault(spec: string): FaultWindow {
  const m = /^(bt|et|xt):([a-z_]+)@(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(spec);
  if (!m) throw new UsageError(`--fault 格式錯誤：${spec}（例 xt:open@120-180）`);
  const code = m[2] as FaultCode;
  if (!(FAULT_CODES as readonly string[]).includes(code)) throw new UsageError(`未知故障碼 ${code}`);
  return { channel: m[1] as Channel, code, startS: Number(m[3]), endS: Number(m[4]) };
}

async function* readSource(path: string | undefined, io: Io): AsyncIterable<string | Uint8Array> {
  if (path === undefined || path === '-') {
    yield* io.stdin;
    return;
  }
  yield* createReadStream(path) as AsyncIterable<Uint8Array>;
}

async function cmdSimulate(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args,
    strict: true,
    options: {
      seed: { type: 'string' },
      interval: { type: 'string' },
      preheat: { type: 'string' },
      drop: { type: 'string' },
      'post-drop': { type: 'string' },
      max: { type: 'string' },
      'no-events': { type: 'boolean' },
      fault: { type: 'string', multiple: true },
      'drop-rate': { type: 'string' },
      'dup-rate': { type: 'string' },
      session: { type: 'string' },
      boot: { type: 'string' },
      realtime: { type: 'boolean' },
    },
  });
  const opts: Partial<SimOptions> = {};
  const set = <K extends keyof SimOptions>(k: K, v: SimOptions[K] | undefined): void => {
    if (v !== undefined) opts[k] = v;
  };
  set('seed', num('seed', values.seed, 0, 2 ** 32 - 1));
  set('intervalMs', num('interval', values.interval, 50, 60_000));
  set('preheatS', num('preheat', values.preheat, 0, 3600));
  set('dropC', num('drop', values.drop, 100, 260));
  set('postDropS', num('post-drop', values['post-drop'], 0, 3600));
  set('maxDurationS', num('max', values.max, 1, 4 * 3600));
  set('dropRate', num('drop-rate', values['drop-rate'], 0, 1));
  set('duplicateRate', num('dup-rate', values['dup-rate'], 0, 1));
  if (values['no-events']) opts.events = false;
  if (values.session !== undefined) opts.sessionId = values.session;
  if (values.boot !== undefined) opts.bootId = values.boot;
  if (values.fault) opts.faults = values.fault.map(parseFault);

  let gen: Generator<Message>;
  try {
    gen = simulate(opts);
    const first = gen.next();
    if (!first.done) await io.stdout(encodeLine(first.value));
  } catch (e) {
    if (e instanceof RangeError) throw new UsageError(e.message);
    throw e;
  }
  const interval = opts.intervalMs ?? DEFAULT_SIM_OPTIONS.intervalMs;
  let lastElapsed = 0;
  for (const m of gen) {
    if (values.realtime && m.type === 'sample' && m.elapsed_ms > lastElapsed) {
      await sleep(Math.min(interval, m.elapsed_ms - lastElapsed));
      lastElapsed = m.elapsed_ms;
    }
    await io.stdout(encodeLine(m));
  }
  return 0;
}

async function cmdValidate(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: { strict: { type: 'boolean' } } });
  const r = await ingest(readSource(positionals[0], io));
  let errors = 0;
  for (const issue of r.invalid) {
    errors++;
    io.stderr(`第 ${issue.line} 行：${issue.errors.join('；')}\n`);
  }
  for (const c of r.conflicts) {
    errors++;
    io.stderr(`[${c.session_id}/${c.boot_id}] 衝突：${c.message}\n`);
  }
  for (const t of r.timeRegressions) {
    errors++;
    io.stderr(`[${t.session_id}/${t.boot_id}] 時間倒退：${t.message}\n`);
  }
  let gapCount = 0;
  for (const s of r.tracker.streams.values()) {
    for (const [a, b] of r.tracker.gaps(s.session_id, s.boot_id)) {
      gapCount++;
      io.stderr(`[${s.session_id}/${s.boot_id}] 缺口：seq ${a === b ? a : `${a}～${b}`}\n`);
    }
  }
  const counts = Object.entries(r.counts).map(([k, v]) => `${k}=${v}`).join(' ');
  await io.stdout(
    `行數 ${r.lines}｜有效 ${counts || '0'}｜無效 ${r.invalid.length}｜重複 ${r.tracker.duplicates}｜衝突 ${r.tracker.conflicts}｜缺口 ${gapCount}\n` +
      `資料來源：${dataSourceLabel(r.hellos)}\n`,
  );
  if (errors > 0) return 1;
  if (values.strict && gapCount > 0) return 1;
  return 0;
}

function parseWindow(raw: string | undefined): number {
  if (raw === undefined) return ROR_WINDOW_DEFAULT_S;
  const w = Number(raw);
  try {
    assertWindow(w);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  return w;
}

async function cmdAnalyze(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: { window: { type: 'string' }, json: { type: 'boolean' } },
  });
  const windowS = parseWindow(values.window);
  const r = await ingest(readSource(positionals[0], io));
  if (r.invalid.length > 0) io.stderr(`警告：${r.invalid.length} 行無效已略過（可用 validate 查看）\n`);
  const label = dataSourceLabel(r.hellos);
  const reports = [...r.tracker.streams.values()].map((s) => analyzeStream(r, s.session_id, s.boot_id, windowS));
  if (values.json) {
    await io.stdout(JSON.stringify({ source: label, streams: reports }, null, 2) + '\n');
  } else if (reports.length === 0) {
    await io.stdout('沒有樣本或事件資料\n');
  } else {
    await io.stdout(reports.map((rep) => formatReport(rep, label)).join('\n\n') + '\n');
  }
  return r.invalid.length > 0 ? 1 : 0;
}

const csvCell = (v: number | string | null | undefined): string => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function cmdExport(args: string[], io: Io): Promise<number> {
  const [format, ...rest] = args;
  if (format !== 'csv') throw new UsageError('目前僅支援 export csv');
  const { values, positionals } = parseArgs({ args: rest, strict: true, allowPositionals: true, options: { window: { type: 'string' } } });
  const windowS = parseWindow(values.window);
  const r = await ingest(readSource(positionals[0], io));
  if (r.invalid.length > 0) io.stderr(`警告：${r.invalid.length} 行無效已略過\n`);
  const rows: string[] = [
    ['session_id', 'boot_id', 'seq', 'elapsed_s', 'bt', 'et', 'xt', 'bt_ror', 'et_ror', 'fault_bt', 'fault_et', 'fault_xt', 'event', 'event_source'].join(','),
  ];
  for (const s of r.tracker.streams.values()) {
    const { samples } = splitStream(r, s.session_id, s.boot_id);
    const ror: Record<'bt' | 'et', Map<number, number | null>> = { bt: new Map(), et: new Map() };
    for (const ch of ['bt', 'et'] as const) {
      const values = computeRor(samples.map((x) => ({ elapsed_ms: x.elapsed_ms, value: x[ch] })), { windowS });
      samples.forEach((x, i) => ror[ch].set(x.seq, values[i] ?? null));
    }
    for (const m of r.tracker.ordered(s.session_id, s.boot_id)) {
      const base = [m.session_id, m.boot_id, m.seq, m.elapsed_ms / 1000];
      if (m.type === 'sample') {
        const rb = ror.bt.get(m.seq) ?? null;
        const re = ror.et.get(m.seq) ?? null;
        rows.push(
          [...base, m.bt, m.et, m.xt, rb === null ? null : rb.toFixed(2), re === null ? null : re.toFixed(2),
            ...CHANNELS.map((c) => m.faults?.[c]), null, null].map(csvCell).join(','),
        );
      } else {
        rows.push([...base, null, null, null, null, null, null, null, null, m.event, m.source].map(csvCell).join(','));
      }
    }
  }
  await io.stdout(rows.join('\n') + '\n');
  return r.invalid.length > 0 ? 1 : 0;
}

export async function run(argv: string[], io: Io): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case 'simulate':
        return await cmdSimulate(rest, io);
      case 'validate':
        return await cmdValidate(rest, io);
      case 'analyze':
        return await cmdAnalyze(rest, io);
      case 'export':
        return await cmdExport(rest, io);
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        await io.stdout(HELP + '\n');
        return 0;
      default:
        throw new UsageError(`未知指令 ${cmd}`);
    }
  } catch (e) {
    const err = e as Error & { code?: string };
    if (e instanceof UsageError || err.code?.startsWith('ERR_PARSE_ARGS')) {
      io.stderr(`用法錯誤：${err.message}\n執行 roastlab help 查看說明\n`);
      return 2;
    }
    if (err.code === 'ENOENT') {
      io.stderr(`找不到檔案：${err.message}\n`);
      return 2;
    }
    throw e;
  }
}
