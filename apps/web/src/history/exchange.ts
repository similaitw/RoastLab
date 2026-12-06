import { CHANNELS, Event as EventSchema, Sample as SampleSchema, type Event, type Sample } from '@roastlab/protocol';
import { RECORD_SCHEMA_VERSION, type RoastRecord } from './types';

/* ===== 匯出 ===== */

/** 完整紀錄 JSON（含原始 samples / events）。 */
export function recordToJson(record: RoastRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

export const CSV_COLUMNS = ['elapsed_ms', 'bt', 'et', 'xt', 'faults', 'event', 'event_value', 'event_source', 'simulated'] as const;

const csvCell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** 故障欄：`et:open;xt:no_response`，無故障為空白。 */
export function faultsCell(s: Sample): string {
  return CHANNELS.flatMap((c) => (s.faults?.[c] ? [`${c}:${s.faults[c]}`] : [])).join(';');
}

/**
 * CSV：樣本與事件各一列，依 elapsed_ms（同時間依 seq）排序。
 * 樣本列的事件欄空白；事件列的溫度欄空白。無效值一律空白，不填 0。
 * 每列帶 simulated 欄，避免檔案離開本系統後被誤認為實測。
 */
export function recordToCsv(record: RoastRecord): string {
  const rows: Array<{ ms: number; seq: number; cells: unknown[] }> = [];
  const sim = record.simulated ? 'true' : 'false';
  for (const s of record.samples) rows.push({ ms: s.elapsed_ms, seq: s.seq, cells: [s.elapsed_ms, s.bt, s.et, s.xt, faultsCell(s), null, null, null, sim] });
  for (const e of record.events) rows.push({ ms: e.elapsed_ms, seq: e.seq, cells: [e.elapsed_ms, null, null, null, null, e.event, e.value, e.source, sim] });
  rows.sort((a, b) => a.ms - b.ms || a.seq - b.seq);
  return `${[CSV_COLUMNS.join(','), ...rows.map((r) => r.cells.map(csvCell).join(','))].join('\r\n')}\r\n`;
}

/**
 * 下載檔名：roastlab-日期-時分[-標題中的英數字]，模擬資料加註 -SIMULATED。
 * 只用 ASCII：部分瀏覽器（實測 headless Chromium）遇到非 ASCII 的 download 檔名會退回 "download"。
 */
export function exportFileName(record: RoastRecord, ext: 'json' | 'csv'): string {
  const stamp = record.createdAt.slice(0, 16).replace('T', '-').replace(':', '');
  const title = record.title.replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return `roastlab-${stamp}${title ? `-${title}` : ''}${record.simulated ? '-SIMULATED' : ''}.${ext}`;
}

/* ===== 匯入 ===== */

export type ImportResult = { ok: true; record: RoastRecord; renamed: boolean } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strOrNull = (v: unknown) => v === null || typeof v === 'string';

/**
 * 驗證並匯入 JSON 紀錄：
 * - 外層欄位逐一檢查型別；samples / events 每筆以 @roastlab/protocol 的 Zod schema 驗證。
 * - 所有樣本與事件須屬同一批次（boot_id、session_id 一致），序號不可重複。
 * - id 與既有紀錄衝突時改用 newId() 產生的新 id（不覆寫既有紀錄）。
 * 資料原樣保留，不補值、不重排。
 */
export function parseRecordJson(text: string, existingIds: ReadonlySet<string>, newId: () => string): ImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: '不是有效的 JSON 檔案' };
  }
  if (!isObj(raw)) return { ok: false, error: '格式錯誤：最外層必須是物件' };
  if (raw.schema !== RECORD_SCHEMA_VERSION) return { ok: false, error: `不支援的紀錄格式版本：${JSON.stringify(raw.schema)}（支援 ${RECORD_SCHEMA_VERSION}）` };
  if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 128) return { ok: false, error: 'id 必須是 1–128 字的字串' };
  if (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt))) return { ok: false, error: 'createdAt 必須是 ISO 8601 時間' };
  if (typeof raw.title !== 'string') return { ok: false, error: 'title 必須是字串' };
  if (typeof raw.notes !== 'string') return { ok: false, error: 'notes 必須是字串' };
  if (typeof raw.simulated !== 'boolean') return { ok: false, error: 'simulated 必須是 true 或 false' };
  const src = raw.source;
  if (!isObj(src) || !strOrNull(src.bootId) || !strOrNull(src.sessionId) || !strOrNull(src.model) || !strOrNull(src.firmware)) {
    return { ok: false, error: 'source 欄位格式錯誤（bootId、sessionId、model、firmware 須為字串或 null）' };
  }
  if (!Array.isArray(raw.samples) || !Array.isArray(raw.events)) return { ok: false, error: 'samples、events 必須是陣列' };
  if (raw.samples.length === 0) return { ok: false, error: '沒有任何樣本' };

  const samples: Sample[] = [];
  for (const [i, s] of raw.samples.entries()) {
    const r = SampleSchema.safeParse(s);
    if (!r.success) return { ok: false, error: `samples[${i}] 格式錯誤：${issueText(r.error.issues)}` };
    samples.push(r.data);
  }
  const events: Event[] = [];
  for (const [i, e] of raw.events.entries()) {
    const r = EventSchema.safeParse(e);
    if (!r.success) return { ok: false, error: `events[${i}] 格式錯誤：${issueText(r.error.issues)}` };
    events.push(r.data);
  }

  const all = [...samples, ...events];
  const boot = all[0]!.boot_id;
  const session = all[0]!.session_id;
  if (all.some((m) => m.boot_id !== boot || m.session_id !== session)) return { ok: false, error: '樣本與事件不屬於同一批次（boot_id／session_id 不一致）' };
  if ((src.bootId !== null && src.bootId !== boot) || (src.sessionId !== null && src.sessionId !== session)) {
    return { ok: false, error: 'source 的 bootId／sessionId 與資料不符' };
  }
  const seqs = new Set<number>();
  for (const m of all) {
    if (seqs.has(m.seq)) return { ok: false, error: `序號 ${m.seq} 重複` };
    seqs.add(m.seq);
  }

  const renamed = existingIds.has(raw.id);
  let id = raw.id;
  if (renamed) {
    do id = newId();
    while (existingIds.has(id));
  }
  const record: RoastRecord = {
    schema: RECORD_SCHEMA_VERSION,
    id,
    createdAt: raw.createdAt,
    title: raw.title,
    notes: raw.notes,
    simulated: raw.simulated,
    source: { bootId: src.bootId as string | null, sessionId: src.sessionId as string | null, model: src.model as string | null, firmware: src.firmware as string | null },
    samples,
    events,
  };
  return { ok: true, record, renamed };
}

function issueText(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string {
  return issues
    .slice(0, 3)
    .map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`)
    .join('; ');
}
