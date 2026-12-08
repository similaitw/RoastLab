import { ROR_WINDOW_MAX_MS, ROR_WINDOW_MIN_MS, type SmoothingMethod } from '@roastlab/roast-engine';

/**
 * V0.6 單通道 BT 介面偏好設定，存在瀏覽器 localStorage。
 * 溫度平滑與 RoR 設定只影響畫面與斜率計算，原始感測溫度原樣保存於 IndexedDB。
 */
export type ThemePref = 'auto' | 'light' | 'dark';

export interface Prefs {
  showBtRor: boolean;
  rorWindowS: number;
  smoothingMethod: SmoothingMethod;
  /** EMA 平滑係數 (0.1–1.0) */
  smoothingAlpha: number;
  /** SMA 視窗點數 (2–20) */
  smoothingPoints: number;
  theme: ThemePref;
  /** 選定的參考曲線紀錄 id（RoastStore 內）；null＝未選。 */
  referenceId: string | null;
}

export const DEFAULT_PREFS: Prefs = {
  showBtRor: true,
  rorWindowS: 15,
  smoothingMethod: 'ema',
  smoothingAlpha: 0.35,
  smoothingPoints: 5,
  theme: 'auto',
  referenceId: null,
};

export const PREFS_KEY = 'roastlab.prefs.v2';

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};

export function parsePrefs(raw: string | null): Prefs {
  if (!raw) return structuredClone(DEFAULT_PREFS);
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return structuredClone(DEFAULT_PREFS);
  }
  const d = obj(data);
  const w = typeof d.rorWindowS === 'number' ? d.rorWindowS : NaN;
  const windowOk = Number.isFinite(w) && w * 1000 >= ROR_WINDOW_MIN_MS && w * 1000 <= ROR_WINDOW_MAX_MS;

  const sm = d.smoothingMethod;
  const methodOk = sm === 'none' || sm === 'ema' || sm === 'sma';

  const alpha = typeof d.smoothingAlpha === 'number' ? d.smoothingAlpha : NaN;
  const alphaOk = Number.isFinite(alpha) && alpha > 0 && alpha <= 1;

  const pts = typeof d.smoothingPoints === 'number' ? d.smoothingPoints : NaN;
  const ptsOk = Number.isInteger(pts) && pts >= 1 && pts <= 60;

  return {
    showBtRor: bool(d.showBtRor, DEFAULT_PREFS.showBtRor),
    rorWindowS: windowOk ? w : DEFAULT_PREFS.rorWindowS,
    smoothingMethod: methodOk ? sm : DEFAULT_PREFS.smoothingMethod,
    smoothingAlpha: alphaOk ? alpha : DEFAULT_PREFS.smoothingAlpha,
    smoothingPoints: ptsOk ? pts : DEFAULT_PREFS.smoothingPoints,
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
    return structuredClone(DEFAULT_PREFS);
  }
}

export function savePrefs(storage: StorageLike | null, prefs: Prefs): void {
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota / privacy mode error
  }
}

export function seriesVisibility(p: Prefs): { bt: boolean; btRor: boolean } {
  return { bt: true, btRor: p.showBtRor };
}
