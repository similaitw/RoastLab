import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RoastRecord, RoastStore } from '../history/types';
import type { Prefs } from '../prefs';
import { buildReferenceCurve, type ReferenceCurve } from './curve';
import { parseRecordJson, type ParseResult } from './importRecord';

export type ReferenceOrigin = 'store' | 'file';

export interface ReferenceState {
  record: RoastRecord | null;
  curve: ReferenceCurve | null;
  origin: ReferenceOrigin | null;
  error: string | null;
  /** 從 RoastStore 選一筆；id 會存進 prefs.referenceId。 */
  select: (id: string) => Promise<boolean>;
  /** 匯入 JSON 文字；匯入的參考只留在本次頁面，不寫入 store（儲存由紀錄功能負責）。 */
  importText: (text: string) => ParseResult;
  clear: () => void;
}

/**
 * 參考曲線狀態：集中在此，讓 App.tsx 只需一行。
 * 啟動時若 prefs.referenceId 在 store 中找得到，就自動載回。
 */
export function useReference(store: RoastStore, prefs: Prefs, setPrefs: (p: Prefs) => void): ReferenceState {
  const [record, setRecord] = useState<RoastRecord | null>(null);
  const [origin, setOrigin] = useState<ReferenceOrigin | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  useEffect(() => {
    const id = prefsRef.current.referenceId;
    if (!id) return;
    let cancelled = false;
    store
      .get(id)
      .then((r) => {
        if (cancelled || !r) return;
        setRecord(r);
        setOrigin('store');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [store]);

  const rorWindowMs = prefs.rorWindowS * 1000;
  const curve = useMemo(() => (record ? buildReferenceCurve(record, { rorWindowMs }) : null), [record, rorWindowMs]);

  const select = useCallback(
    async (id: string) => {
      try {
        const r = await store.get(id);
        if (!r) {
          setError('找不到這筆紀錄');
          return false;
        }
        setRecord(r);
        setOrigin('store');
        setError(null);
        setPrefs({ ...prefsRef.current, referenceId: id });
        return true;
      } catch (e) {
        setError(`讀取紀錄失敗：${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    },
    [store, setPrefs],
  );

  const importText = useCallback(
    (text: string) => {
      const r = parseRecordJson(text);
      if (!r.ok) {
        setError(r.error);
        return r;
      }
      setRecord(r.record);
      setOrigin('file');
      setError(null);
      if (prefsRef.current.referenceId !== null) setPrefs({ ...prefsRef.current, referenceId: null });
      return r;
    },
    [setPrefs],
  );

  const clear = useCallback(() => {
    setRecord(null);
    setOrigin(null);
    setError(null);
    if (prefsRef.current.referenceId !== null) setPrefs({ ...prefsRef.current, referenceId: null });
  }, [setPrefs]);

  return { record, curve, origin, error, select, importText, clear };
}
