import { useEffect, useRef } from 'react';
import { ROR_WINDOW_MAX_MS, ROR_WINDOW_MIN_MS, type SmoothingMethod } from '@roastlab/roast-engine';
import type { Prefs, ThemePref } from '../prefs';

interface Props {
  open: boolean;
  prefs: Prefs;
  onChange: (p: Prefs) => void;
  onClose: () => void;
}

const WINDOWS = [5, 10, 15, 20, 30, 45, 60].filter((s) => s * 1000 >= ROR_WINDOW_MIN_MS && s * 1000 <= ROR_WINDOW_MAX_MS);
const SMOOTH_WINDOWS: Array<[number, string]> = [
  [1, '1 秒（輕微）'],
  [2, '2 秒'],
  [3, '3 秒（預設）'],
  [5, '5 秒'],
  [8, '8 秒（強平滑）'],
];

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
          <h2>顯示與運算設定</h2>
          <button className="ghost" onClick={onClose} type="button" aria-label="關閉">
            ✕
          </button>
        </header>

        <section>
          <h3>BT 豆溫平滑濾波</h3>
          <div className="segmented" role="radiogroup" aria-label="溫度平滑方式">
            {(
              [
                ['none', '原始值'],
                ['ema', 'EMA 指數'],
                ['sma', 'SMA 平均'],
                ['median', '中位數'],
              ] as [SmoothingMethod, string][]
            ).map(([m, label]) => (
              <button
                aria-checked={prefs.smoothingMethod === m}
                className={prefs.smoothingMethod === m ? 'on' : ''}
                key={m}
                onClick={() => set({ smoothingMethod: m })}
                role="radio"
                type="button"
              >
                {label}
              </button>
            ))}
          </div>

          {prefs.smoothingMethod !== 'none' && (
            <label className="switch-row">
              <span>
                平滑視窗
                <small>依實際時間計算，不假定固定 500ms；視窗越長越平順、延遲越大（約視窗一半）</small>
              </span>
              <select
                aria-label="平滑視窗"
                value={prefs.smoothingWindowS}
                onChange={(e) => set({ smoothingWindowS: Number(e.target.value) })}
              >
                {SMOOTH_WINDOWS.map(([val, text]) => (
                  <option key={val} value={val}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
          )}

          <p className="hint">平滑僅作用於即時曲線與 RoR 斜率；IndexedDB 紀錄與匯出一律保留 MAX31855 原始溫度。</p>
        </section>

        <section>
          <h3>BT RoR 線性迴歸</h3>
          <label className="switch-row">
            <span>顯示 BT RoR 升溫率曲線</span>
            <input
              type="checkbox"
              role="switch"
              checked={prefs.showBtRor}
              onChange={(e) => set({ showBtRor: e.target.checked })}
            />
          </label>
          <label className="switch-row">
            <span>最小平方迴歸視窗</span>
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
              <button
                aria-checked={prefs.theme === v}
                className={prefs.theme === v ? 'on' : ''}
                key={v}
                onClick={() => set({ theme: v })}
                role="radio"
                type="button"
              >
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
