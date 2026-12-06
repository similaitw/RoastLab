import { useEffect, useRef } from 'react';
import { ROR_WINDOW_MAX_MS, ROR_WINDOW_MIN_MS } from '@roastlab/roast-engine';
import type { Prefs, ThemePref } from '../prefs';

interface Props {
  open: boolean;
  prefs: Prefs;
  onChange: (p: Prefs) => void;
  onClose: () => void;
}

const WINDOWS = [5, 10, 15, 20, 30, 45, 60].filter((s) => s * 1000 >= ROR_WINDOW_MIN_MS && s * 1000 <= ROR_WINDOW_MAX_MS);

function Switch({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={`switch-row${disabled ? ' disabled' : ''}`}>
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function SettingsSheet({ open, prefs, onChange, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const set = (patch: Partial<Prefs>) => onChange({ ...prefs, ...patch });

  return (
    <dialog className="sheet" ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="sheet-body">
        <header className="sheet-head">
          <h2>顯示設定</h2>
          <button className="ghost" onClick={onClose} type="button" aria-label="關閉">
            ✕
          </button>
        </header>

        <section>
          <h3>溫度通道</h3>
          <Switch checked disabled label="BT 豆溫" hint="必要通道" onChange={() => undefined} />
          <Switch
            checked={prefs.channels.et}
            label="ET 環境溫"
            hint="未安裝探棒時關閉"
            onChange={(et) => set({ channels: { ...prefs.channels, et } })}
          />
          <Switch
            checked={prefs.channels.xt}
            label="XT 排氣／自訂"
            hint="未安裝探棒時關閉"
            onChange={(xt) => set({ channels: { ...prefs.channels, xt } })}
          />
          <p className="hint">關閉只影響畫面與警示，裝置仍照常記錄原始資料。</p>
        </section>

        <section>
          <h3>RoR</h3>
          <Switch checked={prefs.ror.bt} label="顯示 BT RoR 曲線" onChange={(bt) => set({ ror: { ...prefs.ror, bt } })} />
          <Switch
            checked={prefs.ror.et && prefs.channels.et}
            disabled={!prefs.channels.et}
            label="顯示 ET RoR 曲線"
            onChange={(et) => set({ ror: { ...prefs.ror, et } })}
          />
          <label className="switch-row">
            <span>計算視窗</span>
            <select value={prefs.rorWindowS} onChange={(e) => set({ rorWindowS: Number(e.target.value) })}>
              {WINDOWS.map((s) => (
                <option key={s} value={s}>
                  {s} 秒
                </option>
              ))}
            </select>
          </label>
        </section>

        <section>
          <h3>主題</h3>
          <div className="segmented" role="radiogroup" aria-label="主題">
            {(
              [
                ['auto', '跟隨系統'],
                ['light', '淺色'],
                ['dark', '深色'],
              ] as [ThemePref, string][]
            ).map(([v, label]) => (
              <button aria-checked={prefs.theme === v} className={prefs.theme === v ? 'on' : ''} key={v} onClick={() => set({ theme: v })} role="radio" type="button">
                {label}
              </button>
            ))}
          </div>
        </section>
        <p className="hint">設定存在這台裝置的瀏覽器中。</p>
      </div>
    </dialog>
  );
}
