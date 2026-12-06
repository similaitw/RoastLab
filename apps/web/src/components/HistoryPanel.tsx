import { useCallback, useEffect, useRef, useState } from 'react';
import type { MilestoneEvent } from '@roastlab/protocol';
import { formatClock } from '../derive';
import { EVENT_LABEL } from '../labels';
import { randomId } from '../history/capture';
import { compareColumn, MAX_COMPARE, TABLE_MILESTONES, toggleSelection, type CompareColumn } from '../history/compare';
import { exportFileName, parseRecordJson, recordToCsv, recordToJson } from '../history/exchange';
import type { RecordSummary, RoastRecord, RoastStore } from '../history/types';
import { COMPARE_LETTERS, CompareChart, compareColorVar } from './CompareChart';

interface Props {
  open: boolean;
  onClose: () => void;
  store: RoastStore | null;
  persistent: boolean;
  /** 外部新增紀錄時遞增，觸發重新載入。 */
  revision: number;
  theme: string;
}

const fmtMs = (ms: number | null) => (ms === null ? '未知' : formatClock(ms));
const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Msg = { kind: 'ok' | 'error'; text: string } | null;

/** 烘焙紀錄：列表、編輯標題備註、刪除、匯出入、勾選比較。資料只存在這個瀏覽器。 */
export function HistoryPanel({ open, onClose, store, persistent, revision, theme }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<RecordSummary[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ id: string; title: string; notes: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [compare, setCompare] = useState<RoastRecord[] | null>(null);
  const [showEt, setShowEt] = useState(false);
  const [showRor, setShowRor] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const reload = useCallback(async () => {
    if (!store) return;
    try {
      const list = await store.list();
      setItems(list);
      setSelected((s) => s.filter((id) => list.some((r) => r.id === id)));
    } catch (e) {
      setMsg({ kind: 'error', text: `讀取紀錄失敗：${(e as Error).message}` });
    }
  }, [store]);

  useEffect(() => {
    if (open) void reload();
  }, [open, revision, reload]);

  const fail = (text: string) => (e: unknown) => setMsg({ kind: 'error', text: `${text}：${(e as Error).message ?? String(e)}` });

  const startEdit = async (id: string) => {
    const r = await store?.get(id).catch(fail('讀取失敗'));
    if (r) setEditing({ id, title: r.title, notes: r.notes });
  };

  const saveEdit = async () => {
    if (!store || !editing) return;
    try {
      await store.updateMeta(editing.id, { title: editing.title.trim() || '未命名烘焙', notes: editing.notes });
      setEditing(null);
      setMsg({ kind: 'ok', text: '已更新標題與備註（原始溫度與事件未變動）' });
      await reload();
    } catch (e) {
      fail('更新失敗')(e);
    }
  };

  const doDelete = async (id: string) => {
    if (!store) return;
    try {
      await store.remove(id);
      setConfirmDelete(null);
      setMsg({ kind: 'ok', text: '已刪除紀錄' });
      await reload();
    } catch (e) {
      fail('刪除失敗')(e);
    }
  };

  const exportAs = async (id: string, ext: 'json' | 'csv') => {
    const r = await store?.get(id).catch(fail('讀取失敗'));
    if (!r) return;
    if (ext === 'json') download(exportFileName(r, 'json'), recordToJson(r), 'application/json');
    else download(exportFileName(r, 'csv'), `﻿${recordToCsv(r)}`, 'text/csv;charset=utf-8');
  };

  const importFile = async (file: File) => {
    if (!store) return;
    try {
      const existing = new Set((await store.list()).map((r) => r.id));
      const result = parseRecordJson(await file.text(), existing, randomId);
      if (!result.ok) {
        setMsg({ kind: 'error', text: `匯入失敗：${result.error}` });
        return;
      }
      await store.add(result.record);
      setMsg({
        kind: 'ok',
        text: `已匯入「${result.record.title}」${result.record.simulated ? '（模擬資料）' : ''}${result.renamed ? '；ID 與既有紀錄重複，已改用新 ID' : ''}`,
      });
      await reload();
    } catch (e) {
      fail('匯入失敗')(e);
    }
  };

  const openCompare = async () => {
    if (!store) return;
    try {
      const recs = await Promise.all(selected.map((id) => store.get(id)));
      setMsg(null);
      setCompare(recs.filter((r): r is RoastRecord => r !== null));
    } catch (e) {
      fail('讀取失敗')(e);
    }
  };

  const close = () => {
    setConfirmDelete(null);
    setEditing(null);
    onClose();
  };

  return (
    <dialog className="sheet history-sheet" ref={ref} onClose={close} onClick={(e) => e.target === ref.current && close()} aria-label="烘焙紀錄">
      <div className="sheet-body">
        <header className="sheet-head">
          <h2>{compare ? '曲線比較' : '烘焙紀錄'}</h2>
          <button className="ghost" onClick={close} type="button" aria-label="關閉">
            ✕
          </button>
        </header>
        <p className="hint">
          紀錄只存在這台裝置的瀏覽器（IndexedDB），不會上傳；清除瀏覽器資料或換裝置就看不到，請用 JSON 匯出備份。
          {!persistent && store && <b className="warn-text"> 此瀏覽器無法使用 IndexedDB，紀錄只保留到關閉頁面。</b>}
        </p>
        {msg && (
          <p className={`history-msg ${msg.kind}`} role="status">
            {msg.text}
          </p>
        )}

        {compare ? (
          <CompareView records={compare} onBack={() => {
              setMsg(null);
              setCompare(null);
            }} showEt={showEt} showRor={showRor} setShowEt={setShowEt} setShowRor={setShowRor} theme={theme} />
        ) : (
          <>
            <div className="history-toolbar">
              <button className="primary" disabled={selected.length < 2} onClick={() => void openCompare()} type="button">
                比較所選（{selected.length}/{MAX_COMPARE}）
              </button>
              <button onClick={() => fileRef.current?.click()} type="button" disabled={!store}>
                匯入 JSON
              </button>
              <input
                accept=".json,application/json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void importFile(f);
                }}
                ref={fileRef}
                type="file"
                data-testid="import-file"
              />
              <span className="hint">勾選 2–{MAX_COMPARE} 筆，以入豆對齊比較。</span>
            </div>

            {!store || items === null ? (
              <p className="hint">載入中…</p>
            ) : items.length === 0 ? (
              <p className="hint">尚無紀錄。烘焙完成（冷卻完成）時會自動儲存，也可按上方「儲存紀錄」。</p>
            ) : (
              <ul className="history-list">
                {items.map((r) => {
                  const checked = selected.includes(r.id);
                  const full = !checked && selected.length >= MAX_COMPARE;
                  return (
                    <li className={`history-item${checked ? ' selected' : ''}`} key={r.id}>
                      <label className="history-check">
                        <input
                          aria-label={`選取 ${r.title} 比較`}
                          checked={checked}
                          disabled={full}
                          onChange={() => setSelected((s) => toggleSelection(s, r.id))}
                          type="checkbox"
                        />
                      </label>
                      <div className="history-main">
                        {editing?.id === r.id ? (
                          <form
                            className="history-edit"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void saveEdit();
                            }}
                          >
                            <input aria-label="標題" maxLength={120} value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
                            <textarea aria-label="備註" rows={3} maxLength={4000} placeholder="備註（豆子、火力、杯測心得…）" value={editing.notes} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} />
                            <div className="row-actions">
                              <button className="primary" type="submit">
                                儲存
                              </button>
                              <button onClick={() => setEditing(null)} type="button">
                                取消
                              </button>
                            </div>
                          </form>
                        ) : (
                          <>
                            <div className="history-title">
                              <strong>{r.title}</strong>
                              {r.simulated && <span className="badge sim">模擬</span>}
                            </div>
                            <div className="history-meta">
                              <time dateTime={r.createdAt}>{fmtDate(r.createdAt)}</time>
                              <span>烘焙 {fmtMs(r.roastMs)}</span>
                              <span>{r.sampleCount} 筆樣本</span>
                            </div>
                          </>
                        )}
                        {confirmDelete === r.id && (
                          <div className="confirm-row" role="alert">
                            <span>確定刪除「{r.title}」？刪除後無法復原。</span>
                            <button className="danger" onClick={() => void doDelete(r.id)} type="button">
                              確定刪除
                            </button>
                            <button onClick={() => setConfirmDelete(null)} type="button">
                              取消
                            </button>
                          </div>
                        )}
                      </div>
                      {editing?.id !== r.id && confirmDelete !== r.id && (
                        <div className="row-actions">
                          <button className="ghost" onClick={() => void startEdit(r.id)} type="button">
                            編輯
                          </button>
                          <button className="ghost" onClick={() => void exportAs(r.id, 'json')} type="button">
                            JSON
                          </button>
                          <button className="ghost" onClick={() => void exportAs(r.id, 'csv')} type="button">
                            CSV
                          </button>
                          <button className="ghost danger-text" onClick={() => setConfirmDelete(r.id)} type="button">
                            刪除
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}

function CompareView(props: {
  records: RoastRecord[];
  onBack: () => void;
  showEt: boolean;
  showRor: boolean;
  setShowEt: (v: boolean) => void;
  setShowRor: (v: boolean) => void;
  theme: string;
}) {
  const { records } = props;
  const columns: CompareColumn[] = records.map(compareColumn);
  const plotted = records.filter((r) => r.events.some((e) => e.event === 'CHARGE'));
  const missing = records.filter((r) => !plotted.includes(r));
  const anySim = records.some((r) => r.simulated);
  const letter = (r: RoastRecord) => COMPARE_LETTERS[plotted.indexOf(r)] ?? '—';

  const row = (label: string, cell: (c: CompareColumn) => string) => (
    <tr key={label}>
      <th scope="row">{label}</th>
      {columns.map((c) => (
        <td key={c.id}>{cell(c)}</td>
      ))}
    </tr>
  );
  const btAt = (c: CompareColumn, e: MilestoneEvent) => (c.bt[e] == null ? '' : `（${c.bt[e]!.toFixed(1)}°C）`);

  return (
    <div className="compare-view">
      <div className="history-toolbar">
        <button onClick={props.onBack} type="button">
          ← 返回列表
        </button>
        <label className="demo-auto">
          <input checked={props.showEt} onChange={(e) => props.setShowEt(e.target.checked)} role="switch" type="checkbox" />
          ET
        </label>
        <label className="demo-auto">
          <input checked={props.showRor} onChange={(e) => props.setShowRor(e.target.checked)} role="switch" type="checkbox" />
          BT RoR
        </label>
      </div>
      {anySim && <p className="banner">比較中含模擬資料（標示「模擬」者），非實測曲線。</p>}
      <ul className="compare-legend">
        {plotted.map((r, i) => (
          <li key={r.id} style={{ ['--c' as string]: `var(${compareColorVar(i)})` }}>
            <i />
            <b>{COMPARE_LETTERS[i]}</b> {r.title}
            {r.simulated && <span className="badge sim">模擬</span>}
          </li>
        ))}
      </ul>
      {missing.length > 0 && <p className="hint warn">無入豆事件、無法對齊而未疊圖：{missing.map((r) => r.title).join('、')}</p>}
      {plotted.length > 0 && <CompareChart records={plotted} showEt={props.showEt} showRor={props.showRor} theme={props.theme} />}
      <p className="hint">實線 BT、虛線 ET、點線 BT RoR（15 秒視窗）；時間以入豆為 0。拖曳放大，雙擊還原。</p>

      <div className="table-wrap">
        <table className="compare-table">
          <thead>
            <tr>
              <th scope="col">項目</th>
              {records.map((r) => (
                <th key={r.id} scope="col" style={plotted.includes(r) ? { ['--c' as string]: `var(${compareColorVar(plotted.indexOf(r))})` } : undefined}>
                  <span className="col-letter">{letter(r)}</span> {r.title}
                  {r.simulated && <span className="badge sim">模擬</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {TABLE_MILESTONES.map((e) => row(EVENT_LABEL[e], (c) => (c.times[e] === null ? '未知' : `${formatClock(c.times[e])}${btAt(c, e)}`)))}
            {row('乾燥（入豆→轉黃）', (c) => fmtMs(c.dryingMs))}
            {row('梅納（轉黃→一爆）', (c) => fmtMs(c.maillardMs))}
            {row('發展（一爆→下豆）', (c) => fmtMs(c.developmentMs))}
            {row('總時間（入豆→下豆）', (c) => fmtMs(c.totalMs))}
            {row('發展時間比 DTR', (c) => (c.dtrPct === null ? '未知' : `${c.dtrPct.toFixed(1)}%`))}
          </tbody>
        </table>
      </div>
      <p className="hint">時間相對入豆；缺少事件的項目顯示「未知」，不推估。</p>
    </div>
  );
}
