import type { Event, Hello, RoastState, Sample } from '@roastlab/protocol';
import { RECORD_SCHEMA_VERSION, type RoastRecord, type RoastStore } from './types';

/** DeviceClient 中建立紀錄所需的欄位（測試時可用純物件代替）。 */
export interface CaptureSource {
  hello: Hello | null;
  bootId: string | null;
  sessionId: string | null;
  samples: readonly Sample[];
  events: readonly Event[];
}

export interface CaptureOptions {
  id: string;
  /** 存檔時間。 */
  now: Date;
  title?: string;
}

/** 同一批次的識別字串；沒有批次時為 null。 */
export function sessionKey(src: Pick<CaptureSource, 'bootId' | 'sessionId'>): string | null {
  return src.bootId && src.sessionId ? `${src.bootId}/${src.sessionId}` : null;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 預設標題：本地時間「YYYY-MM-DD HH:mm 烘焙」。 */
export function defaultTitle(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())} 烘焙`;
}

/**
 * 由目前連線的本地副本建立紀錄。samples / events 原樣深拷貝，不補值、不把 null 轉 0。
 * 沒有批次或沒有任何樣本時回傳 null（沒有可存的資料）。
 * 未收到 hello 時無法確認資料來源，simulated 保守地視為 true（寧可標示模擬也不誤標實測）。
 */
export function captureRecord(src: CaptureSource, opts: CaptureOptions): RoastRecord | null {
  if (sessionKey(src) === null || src.samples.length === 0) return null;
  const device = src.hello?.device ?? null;
  return {
    schema: RECORD_SCHEMA_VERSION,
    id: opts.id,
    createdAt: opts.now.toISOString(),
    title: opts.title ?? defaultTitle(opts.now),
    notes: '',
    simulated: device ? device.simulated : true,
    source: {
      bootId: src.bootId,
      sessionId: src.sessionId,
      model: device?.model ?? null,
      firmware: device?.firmware ?? null,
    },
    samples: structuredClone([...src.samples]),
    events: structuredClone([...src.events]),
  };
}

/** 依批次產生的紀錄 ID；同一批次重複存檔時會因 ID 相同被儲存層拒絕。 */
export function recordIdFor(src: Pick<CaptureSource, 'bootId' | 'sessionId'>): string | null {
  const key = sessionKey(src);
  return key === null ? null : `r-${key.replace('/', '-')}`;
}

export function randomId(): string {
  const rnd = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2);
  return `r-${rnd}`;
}

export interface AutoSaveInput {
  state: RoastState;
  key: string | null;
  sampleCount: number;
  /** 尚在補傳中的序號缺口數；有缺口時先等補傳完成再自動存。 */
  gapCount: number;
  saved: ReadonlySet<string>;
}

/** 烘焙進入 DONE 且資料完整（無待補缺口）、本批次尚未存過時自動存檔。 */
export function shouldAutoSave(i: AutoSaveInput): boolean {
  return i.state === 'DONE' && i.key !== null && i.sampleCount > 0 && i.gapCount === 0 && !i.saved.has(i.key);
}

/**
 * 手動「儲存紀錄」是否可用：有資料且本批次未存過。
 * 預熱或烘焙中且連線正常時不開放，避免存成半截紀錄後本批次就不再自動存；斷線時仍可手動存下已收到的部分。
 */
export function canManualSave(i: Omit<AutoSaveInput, 'gapCount'> & { linkOpen: boolean }): boolean {
  if (i.key === null || i.sampleCount === 0 || i.saved.has(i.key)) return false;
  if (i.linkOpen && (i.state === 'PREHEAT' || i.state === 'ROASTING')) return false;
  return true;
}

export type SaveResult = { ok: true; record: RoastRecord; alreadySaved: false } | { ok: true; alreadySaved: true; id: string } | { ok: false; error: string };

/**
 * 存下目前批次。ID 由批次推得；若同 ID 已存在且來源相同，視為已存過（不覆寫原始資料）。
 * 若同 ID 但來源不同（極少見的 boot_id 碰撞），改用隨機 ID。
 */
export async function saveSession(store: RoastStore, src: CaptureSource, now: Date, newId: () => string = randomId): Promise<SaveResult> {
  const id = recordIdFor(src);
  if (id === null) return { ok: false, error: '沒有進行中的批次' };
  const existing = await store.get(id);
  let useId = id;
  if (existing) {
    if (existing.source.bootId === src.bootId && existing.source.sessionId === src.sessionId) return { ok: true, alreadySaved: true, id };
    useId = newId();
  }
  const record = captureRecord(src, { id: useId, now });
  if (!record) return { ok: false, error: '本批次沒有樣本資料' };
  try {
    await store.add(record);
  } catch (e) {
    return { ok: false, error: (e as Error).message || String(e) };
  }
  return { ok: true, record, alreadySaved: false };
}
