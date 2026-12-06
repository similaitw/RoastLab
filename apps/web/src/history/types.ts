import type { Event, Sample } from '@roastlab/protocol';

/**
 * 烘焙紀錄的共用資料格式（紀錄儲存、歷史比較、參考曲線三項功能共用）。
 *
 * 規則（見 AGENTS.md）：
 * - samples / events 為裝置送來的原始資料，存入後唯讀，不可修改或補值；缺值維持 null。
 * - simulated 取自 hello.device.simulated，模擬資料永遠不可標示為實測。
 * - 只有 title / notes 等使用者中繼資料可以編輯。
 */
export const RECORD_SCHEMA_VERSION = 1 as const;

export interface RoastRecord {
  schema: typeof RECORD_SCHEMA_VERSION;
  /** 本地產生的唯一 ID。 */
  id: string;
  /** 存檔時間（ISO 8601）。 */
  createdAt: string;
  title: string;
  notes: string;
  simulated: boolean;
  source: {
    bootId: string | null;
    sessionId: string | null;
    model: string | null;
    firmware: string | null;
  };
  samples: Sample[];
  events: Event[];
}

/** 列表用摘要，不含完整樣本。時間皆為 elapsed_ms；缺少里程碑時為 null。 */
export interface RecordSummary {
  id: string;
  createdAt: string;
  title: string;
  simulated: boolean;
  sampleCount: number;
  chargeMs: number | null;
  dropMs: number | null;
  /** DROP − CHARGE；任一缺少時為 null。 */
  roastMs: number | null;
}

export type RecordMetaPatch = Partial<Pick<RoastRecord, 'title' | 'notes'>>;

/** 紀錄儲存介面；瀏覽器實作用 IndexedDB，測試用記憶體實作。 */
export interface RoastStore {
  /** 依 createdAt 由新到舊。 */
  list(): Promise<RecordSummary[]>;
  get(id: string): Promise<RoastRecord | null>;
  /** 新增；id 已存在時拒絕（原始資料不可覆寫）。 */
  add(record: RoastRecord): Promise<void>;
  updateMeta(id: string, patch: RecordMetaPatch): Promise<void>;
  remove(id: string): Promise<void>;
}

function lastEventMs(events: readonly Event[], name: Event['event']): number | null {
  let ms: number | null = null;
  for (const e of events) if (e.event === name) ms = e.elapsed_ms;
  return ms;
}

export function summarize(record: RoastRecord): RecordSummary {
  const chargeMs = lastEventMs(record.events, 'CHARGE');
  const dropMs = lastEventMs(record.events, 'DROP');
  return {
    id: record.id,
    createdAt: record.createdAt,
    title: record.title,
    simulated: record.simulated,
    sampleCount: record.samples.length,
    chargeMs,
    dropMs,
    roastMs: chargeMs !== null && dropMs !== null ? dropMs - chargeMs : null,
  };
}

/** 記憶體實作，供單元測試與無 IndexedDB 環境使用。 */
export function createMemoryStore(initial: RoastRecord[] = []): RoastStore {
  const map = new Map<string, RoastRecord>();
  for (const r of initial) map.set(r.id, structuredClone(r));
  return {
    async list() {
      return [...map.values()].map(summarize).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async get(id) {
      const r = map.get(id);
      return r ? structuredClone(r) : null;
    },
    async add(record) {
      if (map.has(record.id)) throw new Error(`紀錄 ${record.id} 已存在`);
      map.set(record.id, structuredClone(record));
    },
    async updateMeta(id, patch) {
      const r = map.get(id);
      if (!r) throw new Error(`找不到紀錄 ${id}`);
      if (patch.title !== undefined) r.title = patch.title;
      if (patch.notes !== undefined) r.notes = patch.notes;
    },
    async remove(id) {
      map.delete(id);
    },
  };
}
