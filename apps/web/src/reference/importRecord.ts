import { Event, Sample } from '@roastlab/protocol';
import { RECORD_SCHEMA_VERSION, type RoastRecord } from '../history/types';

/**
 * 解析匯入的參考曲線 JSON（RoastRecord 格式）。
 * samples / events 逐筆以 @roastlab/protocol 的 zod schema 驗證，任何一筆不合格就整份拒絕，
 * 不修正、不補值（原始資料唯讀）。simulated 必須明確給布林值，避免把來源不明的資料當成實測。
 */
export type ParseResult = { ok: true; record: RoastRecord } | { ok: false; error: string };

const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export function parseRecordJson(text: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: '不是有效的 JSON 檔' };
  }
  const d = obj(data);
  if (!d) return { ok: false, error: '格式錯誤：最外層須為物件' };
  if (d.schema !== RECORD_SCHEMA_VERSION) return { ok: false, error: `不支援的紀錄版本：${String(d.schema)}（需為 ${RECORD_SCHEMA_VERSION}）` };
  if (typeof d.id !== 'string' || d.id.length === 0) return { ok: false, error: '缺少 id' };
  if (typeof d.simulated !== 'boolean') return { ok: false, error: '缺少 simulated（是否為模擬資料）欄位' };
  if (!Array.isArray(d.samples)) return { ok: false, error: '缺少 samples 陣列' };
  if (!Array.isArray(d.events)) return { ok: false, error: '缺少 events 陣列' };

  const samples: RoastRecord['samples'] = [];
  for (let i = 0; i < d.samples.length; i++) {
    const r = Sample.safeParse(d.samples[i]);
    if (!r.success) return { ok: false, error: `第 ${i + 1} 筆樣本格式錯誤：${r.error.issues[0]?.message ?? '未知'}` };
    samples.push(r.data);
  }
  if (samples.length === 0) return { ok: false, error: '紀錄沒有任何樣本' };
  const events: RoastRecord['events'] = [];
  for (let i = 0; i < d.events.length; i++) {
    const r = Event.safeParse(d.events[i]);
    if (!r.success) return { ok: false, error: `第 ${i + 1} 筆事件格式錯誤：${r.error.issues[0]?.message ?? '未知'}` };
    events.push(r.data);
  }

  const src = obj(d.source) ?? {};
  return {
    ok: true,
    record: {
      schema: RECORD_SCHEMA_VERSION,
      id: d.id,
      createdAt: typeof d.createdAt === 'string' ? d.createdAt : '',
      title: typeof d.title === 'string' && d.title.trim() ? d.title : '（未命名紀錄）',
      notes: typeof d.notes === 'string' ? d.notes : '',
      simulated: d.simulated,
      source: {
        bootId: strOrNull(src.bootId),
        sessionId: strOrNull(src.sessionId),
        model: strOrNull(src.model),
        firmware: strOrNull(src.firmware),
      },
      samples,
      events,
    },
  };
}
