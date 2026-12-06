import { createMemoryStore, RECORD_SCHEMA_VERSION, summarize, type RecordMetaPatch, type RecordSummary, type RoastRecord, type RoastStore } from './types';

/**
 * 以瀏覽器 IndexedDB 實作 RoastStore（原生 API，無額外依賴）。資料只存在這個瀏覽器本機。
 *
 * 結構（DB_VERSION 1）：
 * - records：完整紀錄（含原始 samples / events），keyPath = id。
 * - summaries：列表用摘要，keyPath = id，索引 createdAt；列表時不必載入全部樣本。
 * 兩者在同一個交易內寫入，保持一致。
 *
 * 升級：onupgradeneeded 依 oldVersion 逐版套用；日後新版只能新增步驟，不改舊步驟。
 */
export const DB_NAME = 'roastlab';
export const DB_VERSION = 1;
const RECORDS = 'records';
const SUMMARIES = 'summaries';

/** 依版本逐步建立／升級結構。 */
export function upgradeDb(db: IDBDatabase, oldVersion: number): void {
  if (oldVersion < 1) {
    db.createObjectStore(RECORDS, { keyPath: 'id' });
    const s = db.createObjectStore(SUMMARIES, { keyPath: 'id' });
    s.createIndex('createdAt', 'createdAt');
  }
  // if (oldVersion < 2) { ...下一版的變更... }
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('交易中止'));
  });
}

export function openRoastDb(factory: IDBFactory = indexedDB, name = DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = factory.open(name, DB_VERSION);
    r.onupgradeneeded = (ev) => upgradeDb(r.result, ev.oldVersion);
    r.onsuccess = () => {
      const db = r.result;
      // 其他分頁要升級時先關閉，避免卡住升級
      db.onversionchange = () => db.close();
      resolve(db);
    };
    r.onerror = () => reject(r.error ?? new Error('無法開啟 IndexedDB'));
    r.onblocked = () => reject(new Error('資料庫被其他分頁占用，請關閉其他 RoastLab 分頁後重試'));
  });
}

/** 讀出的紀錄格式版本檢查；未來版本的資料不嘗試解讀。 */
function checkSchema(r: RoastRecord): RoastRecord {
  if (r.schema !== RECORD_SCHEMA_VERSION) throw new Error(`紀錄 ${r.id} 的格式版本 ${String(r.schema)} 不受支援`);
  return r;
}

export function createIdbStore(factory: IDBFactory = indexedDB, name = DB_NAME): RoastStore {
  let dbp: Promise<IDBDatabase> | null = null;
  const db = () => {
    dbp ??= openRoastDb(factory, name).catch((e) => {
      dbp = null; // 允許下次重試
      throw e;
    });
    return dbp;
  };

  return {
    async list(): Promise<RecordSummary[]> {
      const tx = (await db()).transaction(SUMMARIES, 'readonly');
      const all = await req(tx.objectStore(SUMMARIES).getAll() as IDBRequest<RecordSummary[]>);
      return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async get(id) {
      const tx = (await db()).transaction(RECORDS, 'readonly');
      const r = (await req(tx.objectStore(RECORDS).get(id))) as RoastRecord | undefined;
      return r ? checkSchema(r) : null;
    },

    async add(record) {
      checkSchema(record);
      const tx = (await db()).transaction([RECORDS, SUMMARIES], 'readwrite');
      const finished = done(tx);
      // add（非 put）：id 已存在時以 ConstraintError 失敗，整個交易回滾，不覆寫原始資料
      const r = tx.objectStore(RECORDS).add(record);
      tx.objectStore(SUMMARIES).add(summarize(record));
      try {
        await req(r);
        await finished;
      } catch (e) {
        finished.catch(() => undefined);
        if ((e as DOMException | null)?.name === 'ConstraintError') throw new Error(`紀錄 ${record.id} 已存在`);
        throw e;
      }
    },

    async updateMeta(id, patch: RecordMetaPatch) {
      const tx = (await db()).transaction([RECORDS, SUMMARIES], 'readwrite');
      const finished = done(tx);
      const records = tx.objectStore(RECORDS);
      const current = (await req(records.get(id))) as RoastRecord | undefined;
      if (!current) {
        tx.abort();
        await finished.catch(() => undefined);
        throw new Error(`找不到紀錄 ${id}`);
      }
      // 只允許 title / notes；其他欄位（含原始 samples / events）一律沿用資料庫中的版本
      const next: RoastRecord = { ...current };
      if (typeof patch.title === 'string') next.title = patch.title;
      if (typeof patch.notes === 'string') next.notes = patch.notes;
      records.put(next);
      tx.objectStore(SUMMARIES).put(summarize(next));
      await finished;
    },

    async remove(id) {
      const tx = (await db()).transaction([RECORDS, SUMMARIES], 'readwrite');
      tx.objectStore(RECORDS).delete(id);
      tx.objectStore(SUMMARIES).delete(id);
      await done(tx);
    },
  };
}

/** 瀏覽器有 IndexedDB 時用它，否則（例如部分隱私模式）退回記憶體，並回報是否持久。 */
export async function createBrowserStore(): Promise<{ store: RoastStore; persistent: boolean }> {
  if (typeof indexedDB === 'undefined') return { store: createMemoryStore(), persistent: false };
  try {
    await openRoastDb();
    return { store: createIdbStore(), persistent: true };
  } catch {
    return { store: createMemoryStore(), persistent: false };
  }
}
