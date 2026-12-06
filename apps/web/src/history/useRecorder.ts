import { useCallback, useEffect, useRef, useState } from 'react';
import type { DeviceClient } from '../client';
import { canManualSave, saveSession, sessionKey, shouldAutoSave } from './capture';
import { createBrowserStore } from './idbStore';
import type { RoastStore } from './types';

export interface Recorder {
  /** 尚未開啟完成時為 null。 */
  store: RoastStore | null;
  /** false：瀏覽器不提供 IndexedDB，紀錄只在本次頁面有效。 */
  persistent: boolean;
  /** 目前批次已存檔。 */
  saved: boolean;
  canSave: boolean;
  save: () => void;
  /** 每次新增紀錄遞增，歷史面板據此重新載入。 */
  revision: number;
}

/**
 * 烘焙紀錄存檔掛勾：進入 DONE 時自動存一次；也可手動存。同一批次（boot_id + session_id）只存一次。
 * version 為 DeviceClient.version，用來在資料變動時重新評估。
 */
export function useRecorder(client: DeviceClient, version: number, notify: (text: string, kind: 'ok' | 'error') => void): Recorder {
  const [backend, setBackend] = useState<{ store: RoastStore; persistent: boolean } | null>(null);
  const [revision, setRevision] = useState(0);
  const savedKeys = useRef(new Set<string>());
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  useEffect(() => {
    let alive = true;
    void createBrowserStore().then((b) => alive && setBackend(b));
    return () => {
      alive = false;
    };
  }, []);

  const key = sessionKey(client);
  const state = client.status?.state ?? 'IDLE';

  const save = useCallback(
    async (auto: boolean) => {
      const k = sessionKey(client);
      if (!backend || k === null || savedKeys.current.has(k)) return;
      savedKeys.current.add(k); // 先占位，避免同一批次並行存兩次
      const r = await saveSession(backend.store, client, new Date());
      if (!r.ok) {
        savedKeys.current.delete(k);
        notifyRef.current(`紀錄未儲存：${r.error}`, 'error');
        return;
      }
      setRevision((n) => n + 1);
      if (r.alreadySaved) {
        if (!auto) notifyRef.current('本批次已儲存過', 'ok');
        return;
      }
      notifyRef.current(`${auto ? '烘焙完成，已自動儲存紀錄' : '已儲存紀錄'}${r.record.simulated ? '（模擬資料）' : ''}`, 'ok');
    },
    [backend, client],
  );

  useEffect(() => {
    if (!backend) return;
    const gapCount = client.tracker?.gaps().length ?? 0;
    if (shouldAutoSave({ state, key, sampleCount: client.samples.length, gapCount, saved: savedKeys.current })) void save(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, backend, save]);

  const saved = key !== null && savedKeys.current.has(key);
  return {
    store: backend?.store ?? null,
    persistent: backend?.persistent ?? false,
    saved,
    canSave:
      backend !== null &&
      canManualSave({ state, key, sampleCount: client.samples.length, saved: savedKeys.current, linkOpen: client.link === 'open' }),
    save: () => void save(false),
    revision,
  };
}
