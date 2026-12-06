import { useEffect, useRef, useState } from 'react';
import type { RecordSummary, RoastStore } from '../history/types';
import type { ReferenceState } from '../reference/useReference';
import { formatClock } from '../derive';

interface Props {
  store: RoastStore;
  reference: ReferenceState;
}

/**
 * 參考曲線選擇：從 RoastStore 選一筆，或匯入 RoastRecord JSON 檔。
 * 模擬資料一律標「模擬」；匯入的檔案只在本次頁面使用，不寫入紀錄儲存。
 */
export function ReferencePicker({ store, reference }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<RecordSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    if (!open) return;
    let cancelled = false;
    setList(null);
    setListError(null);
    store
      .list()
      .then((l) => !cancelled && setList(l))
      .catch((e: unknown) => !cancelled && setListError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [open, store]);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const r = reference.importText(await f.text());
    if (file.current) file.current.value = '';
    if (r.ok) setOpen(false);
  };

  const cur = reference.record;
  return (
    <>
      <button
        className={`chip ref${cur ? ' on' : ''}`}
        data-testid="ref-picker"
        onClick={() => setOpen(true)}
        title="選擇參考曲線"
        type="button"
      >
        <i />
        {cur ? `參考：${cur.title}` : '參考曲線'}
        {cur?.simulated && <span className="tag-sim">模擬</span>}
      </button>

      <dialog className="sheet" ref={dialog} onClose={() => setOpen(false)} onClick={(e) => e.target === dialog.current && setOpen(false)}>
        <div className="sheet-body">
          <header className="sheet-head">
            <h2>參考曲線</h2>
            <button className="ghost" onClick={() => setOpen(false)} type="button" aria-label="關閉">
              ✕
            </button>
          </header>

          {cur && reference.curve && (
            <section>
              <h3>目前參考</h3>
              <p className="ref-current">
                {cur.title}
                {cur.simulated && <span className="tag-sim">模擬</span>}
                <small>{reference.origin === 'file' ? '（匯入檔案，僅本次使用）' : '（來自紀錄）'}</small>
              </p>
              {reference.curve.alignment === 'first-sample' && (
                <p className="ref-note">此紀錄沒有入豆（CHARGE）事件，改以第一筆樣本為 0 秒對齊，比較僅供參考。</p>
              )}
              <button className="ghost" onClick={() => reference.clear()} type="button">
                清除參考
              </button>
            </section>
          )}

          <section>
            <h3>從紀錄選擇</h3>
            {listError && <p className="ref-error">讀取紀錄失敗：{listError}</p>}
            {list === null && !listError && <p className="ref-note">讀取中…</p>}
            {list?.length === 0 && <p className="ref-note">尚無儲存的烘焙紀錄。可先匯入 JSON 檔。</p>}
            {list && list.length > 0 && (
              <ul className="ref-list">
                {list.map((s) => (
                  <li key={s.id}>
                    <button
                      className={cur?.id === s.id ? 'on' : ''}
                      onClick={() => void reference.select(s.id).then((ok) => ok && setOpen(false))}
                      type="button"
                    >
                      <span>
                        {s.title}
                        {s.simulated && <span className="tag-sim">模擬</span>}
                      </span>
                      <small>
                        {s.createdAt ? new Date(s.createdAt).toLocaleString() : ''}
                        {s.roastMs !== null ? `・烘焙 ${formatClock(s.roastMs)}` : '・無完整入豆／下豆'}
                      </small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h3>匯入檔案</h3>
            <p className="ref-note">RoastRecord JSON 格式；樣本與事件會逐筆驗證，格式不符時整份不採用。</p>
            <input
              accept="application/json,.json"
              data-testid="ref-file"
              onChange={(e) => void onFile(e.target.files?.[0])}
              ref={file}
              type="file"
            />
          </section>

          {reference.error && (
            <p className="ref-error" role="alert">
              {reference.error}
            </p>
          )}
        </div>
      </dialog>
    </>
  );
}
