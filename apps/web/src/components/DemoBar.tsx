import { useSyncExternalStore } from 'react';
import type { DemoController } from '../demo';

const DEMO_SPEEDS = [1, 5, 10, 20] as const;

/** 展示模式工具列：明確標示資料為瀏覽器內模擬，並可調整速度、自動操作與重來。 */
export function DemoBar({ demo }: { demo: DemoController }) {
  const opts = useSyncExternalStore(
    (cb) => demo.subscribe(cb),
    () => demo.options,
  );
  return (
    <div className="demo-bar" role="region" aria-label="展示模式">
      <span className="demo-title">
        <b>展示模式</b>
        <span className="demo-desc">　瀏覽器內模擬資料，非實測；未連接任何裝置</span>
      </span>
      <div className="demo-controls">
        <div className="segmented small" role="radiogroup" aria-label="模擬速度">
          {DEMO_SPEEDS.map((s) => (
            <button aria-checked={opts.speed === s} className={opts.speed === s ? 'on' : ''} key={s} onClick={() => demo.setSpeed(s)} role="radio" type="button">
              {s}×
            </button>
          ))}
        </div>
        <label className="demo-auto">
          <input type="checkbox" role="switch" checked={opts.auto} onChange={(e) => demo.setAuto(e.target.checked)} />
          自動操作
        </label>
        <button className="ghost" onClick={() => demo.restart()} type="button">
          ↺ 重新開始
        </button>
      </div>
    </div>
  );
}
