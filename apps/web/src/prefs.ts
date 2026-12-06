import { ROR_WINDOW_MAX_MS, ROR_WINDOW_MIN_MS } from '@roastlab/roast-engine';

/**
 * 介面偏好設定，存在瀏覽器 localStorage（每台裝置各自保存）。
 * 通道開關只影響顯示與警示，不刪除或修改原始資料。
 */
export type ThemePref = 'auto' | 'light' | 'dark';

export interface Prefs {
  /** 選用通道；BT 為必要通道，固定啟用。 */
  channels: { et: boolean; xt: boolean };
  /** 曲線上顯示的 RoR 線；ET RoR 需 ET 啟用才會顯示。 */
  ror: { bt: boolean; et: boolean };
  rorWindowS: number;
  theme: ThemePref;
  /** 選定的參考曲線紀錄 id（RoastStore 內）；null＝未選。舊版設定沒有此欄位時視為 null。 */
  referenceId: string | null;
}

export const DEFAULT_PREFS: Prefs = {
  channels: { et: true, xt: true },
  ror: { bt: true, et: false },
  rorWindowS: 15,
  theme: 'auto',
  referenceId: null,
};

export const PREFS_KEY = 'roastlab.prefs.v1';

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

/** 解析儲存的設定；欄位缺漏或格式錯誤時逐欄回到預設，不讓壞資料弄壞介面。 */
export function parsePrefs(raw: string | null): Prefs {
  if (!raw) return structuredClone(DEFAULT_PREFS);
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return structuredClone(DEFAULT_PREFS);
  }
  const d = obj(data);
  const ch = obj(d.channels);
  const ror = obj(d.ror);
  const w = typeof d.rorWindowS === 'number' ? d.rorWindowS : NaN;
  const windowOk = Number.isFinite(w) && w * 1000 >= ROR_WINDOW_MIN_MS && w * 1000 <= ROR_WINDOW_MAX_MS;
  return {
    channels: { et: bool(ch.et, DEFAULT_PREFS.channels.et), xt: bool(ch.xt, DEFAULT_PREFS.channels.xt) },
    ror: { bt: bool(ror.bt, DEFAULT_PREFS.ror.bt), et: bool(ror.et, DEFAULT_PREFS.ror.et) },
    rorWindowS: windowOk ? w : DEFAULT_PREFS.rorWindowS,
    theme: d.theme === 'light' || d.theme === 'dark' || d.theme === 'auto' ? d.theme : DEFAULT_PREFS.theme,
    referenceId: typeof d.referenceId === 'string' && d.referenceId.length > 0 ? d.referenceId : DEFAULT_PREFS.referenceId,
  };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadPrefs(storage: StorageLike | null): Prefs {
  try {
    return parsePrefs(storage?.getItem(PREFS_KEY) ?? null);
  } catch {
    // 隱私模式等情況下 localStorage 可能丟出例外
    return structuredClone(DEFAULT_PREFS);
  }
}

export function savePrefs(storage: StorageLike | null, prefs: Prefs): void {
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 無法保存時仍可使用，只是重新整理後回到預設
  }
}

/** 曲線各數列是否顯示：順序對應 Chart 的 [BT, ET, XT, BT RoR, ET RoR]。 */
export function seriesVisibility(p: Prefs): { bt: boolean; et: boolean; xt: boolean; btRor: boolean; etRor: boolean } {
  return { bt: true, et: p.channels.et, xt: p.channels.xt, btRor: p.ror.bt, etRor: p.ror.et && p.channels.et };
}
