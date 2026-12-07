import { parseRecordJson as parseHistoryRecord } from '../history/exchange';
import type { RoastRecord } from '../history/types';

export type ParseResult = { ok: true; record: RoastRecord } | { ok: false; error: string };

/**
 * 解析匯入的參考曲線 JSON（RoastRecord 格式），與紀錄匯入共用同一套驗證
 * （外層欄位、samples / events 逐筆 Zod 驗證、同批次、序號不重複），不修正、不補值。
 * 參考只在本次頁面使用、不寫入紀錄儲存，所以不必處理 id 衝突。
 */
export function parseRecordJson(text: string): ParseResult {
  const r = parseHistoryRecord(text, new Set(), () => '');
  if (!r.ok) return r;
  if (r.record.samples.length === 0) return { ok: false, error: '參考紀錄沒有任何樣本' };
  return { ok: true, record: r.record };
}
