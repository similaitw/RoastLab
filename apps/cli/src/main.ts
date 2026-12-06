import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';
import { CHANNELS } from '@roastlab/protocol';
import { DEFAULT_ROR_OPTIONS, resolveRoROptions } from '@roastlab/roast-engine';
import { analyzeStream, formatReport, rorSeries } from './analyze';
import { dataSourceLabel, ingest } from './ingest';

export interface Io {
  stdin: AsyncIterable<string | Uint8Array>;
  stdout: (s: string) => void | Promise<void>;
  stderr: (s: string) => void;
}

export class UsageError extends Error {}

export const HELP = `RoastLab CLI：檢查與分析 NDJSON 紀錄（僅分析，不控制加熱）

用法：
  roastlab validate [檔案|-] [--strict]
      驗證每行訊息；回報無效行、序號重複／衝突／缺口、時間倒退
  roastlab analyze [檔案|-] [--window 秒] [--json]
      事件、階段時間、DTR、BT RoR 摘要；缺事件時顯示「未知」
  roastlab export csv [檔案|-] [--window 秒]
      每筆樣本含 BT/ET RoR 的 CSV；無效值為空白，不填 0
  roastlab help

產生模擬資料請用模擬器：pnpm sim -- --stdout --fast
檔案省略或為「-」時讀標準輸入。RoR 視窗預設 ${DEFAULT_ROR_OPTIONS.windowMs / 1000} 秒（5–60）。
結束碼：0 正常；1 資料錯誤；2 用法錯誤。`;

async function* readSource(path: string | undefined, io: Io): AsyncIterable<string | Uint8Array> {
  if (path === undefined || path === '-') yield* io.stdin;
  else yield* createReadStream(path) as AsyncIterable<Uint8Array>;
}

function parseWindowMs(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_ROR_OPTIONS.windowMs;
  const ms = Number(raw) * 1000;
  try {
    if (!Number.isFinite(ms)) throw new RangeError(`--window 須為數值，收到 ${raw}`);
    return resolveRoROptions({ windowMs: ms }).windowMs;
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

async function cmdValidate(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { strict: { type: 'boolean' } } });
  const r = await ingest(readSource(positionals[0], io));
  let errors = 0;
  for (const i of r.invalid) {
    errors++;
    io.stderr(`第 ${i.line} 行：[${i.code}] ${i.detail}\n`);
  }
  for (const c of r.conflicts) {
    errors++;
    io.stderr(`第 ${c.line} 行：衝突，${c.detail}\n`);
  }
  for (const t of r.timeRegressions) {
    errors++;
    io.stderr(`[${t.stream}] 時間倒退：${t.detail}\n`);
  }
  let gapCount = 0;
  for (const s of r.streams) {
    for (const [a, b] of r.deduper.tracker(s).gaps()) {
      gapCount++;
      io.stderr(`[${s.boot_id}/${s.session_id}] 缺口：seq ${a === b ? a : `${a}～${b}`}\n`);
    }
  }
  const counts = Object.entries(r.counts).map(([k, v]) => `${k}=${v}`).join(' ') || '0';
  await io.stdout(
    `行數 ${r.lines}｜有效 ${counts}｜無效 ${r.invalid.length}｜重複 ${r.duplicates}｜衝突 ${r.conflicts.length}｜缺口 ${gapCount}\n` +
      `資料來源：${dataSourceLabel(r.hellos)}\n`,
  );
  return errors > 0 || (values.strict && gapCount > 0) ? 1 : 0;
}

async function cmdAnalyze(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { window: { type: 'string' }, json: { type: 'boolean' } },
  });
  const windowMs = parseWindowMs(values.window);
  const r = await ingest(readSource(positionals[0], io));
  if (r.invalid.length + r.conflicts.length > 0) {
    io.stderr(`警告：${r.invalid.length} 行無效、${r.conflicts.length} 筆衝突已略過（可用 validate 查看）\n`);
  }
  const label = dataSourceLabel(r.hellos);
  const reports = r.streams.map((s) => analyzeStream(s, r.deduper.tracker(s).gaps(), windowMs));
  if (values.json) await io.stdout(`${JSON.stringify({ source: label, streams: reports }, null, 2)}\n`);
  else if (reports.length === 0) await io.stdout('沒有樣本或事件資料\n');
  else await io.stdout(`${reports.map((rep) => formatReport(rep, label)).join('\n\n')}\n`);
  return r.invalid.length + r.conflicts.length > 0 ? 1 : 0;
}

const csvCell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const CSV_HEADER = [
  'boot_id', 'session_id', 'seq', 'elapsed_s', 'bt', 'et', 'xt', 'bt_ror', 'et_ror',
  'fault_bt', 'fault_et', 'fault_xt', 'event', 'event_value', 'event_source',
] as const;

async function cmdExport(args: string[], io: Io): Promise<number> {
  const [format, ...rest] = args;
  if (format !== 'csv') throw new UsageError('目前僅支援 export csv');
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { window: { type: 'string' } } });
  const windowMs = parseWindowMs(values.window);
  const r = await ingest(readSource(positionals[0], io));
  if (r.invalid.length + r.conflicts.length > 0) io.stderr(`警告：${r.invalid.length} 行無效、${r.conflicts.length} 筆衝突已略過\n`);
  const rows: string[] = [CSV_HEADER.join(',')];
  const r2 = (x: number | null | undefined) => (x === null || x === undefined ? null : x.toFixed(2));
  for (const s of r.streams) {
    const ror = rorSeries(s.records, windowMs);
    for (const m of s.records) {
      const base = [m.boot_id, m.session_id, m.seq, m.elapsed_ms / 1000];
      const cells =
        m.type === 'sample'
          ? [...base, m.bt, m.et, m.xt, r2(ror.get(m.seq)?.bt), r2(ror.get(m.seq)?.et), ...CHANNELS.map((c) => m.faults?.[c]), null, null, null]
          : [...base, null, null, null, null, null, null, null, null, m.event, m.value, m.source];
      rows.push(cells.map(csvCell).join(','));
    }
  }
  await io.stdout(`${rows.join('\n')}\n`);
  return r.invalid.length + r.conflicts.length > 0 ? 1 : 0;
}

export async function run(argv: string[], io: Io): Promise<number> {
  // pnpm 會把 `pnpm roastlab -- validate` 中的 `--` 原樣傳入
  const [cmd, ...rest] = argv[0] === '--' ? argv.slice(1) : argv;
  try {
    switch (cmd) {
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
        await io.stdout(`${HELP}\n`);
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
