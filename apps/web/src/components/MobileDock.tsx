import type { ReactNode } from 'react';
import type { EventName, MilestoneEvent, RoastState } from '@roastlab/protocol';
import { formatClock } from '../derive';
import { ROAST_EVENTS } from '../labels';
import type { Recorder } from '../history/useRecorder';
import { EventButton } from './ActionPanel';

interface Props {
  state: RoastState;
  connected: boolean;
  chargeMs: number | null;
  milestones: Partial<Record<MilestoneEvent, number>>;
  suggested: MilestoneEvent | null;
  suggestedTp: { t_ms: number; value: number } | null;
  recorder: Recorder;
  canMark: (event: EventName, value?: number | null) => boolean;
  onMark: (event: EventName, value?: number | null) => void;
  onStart: () => void;
  onReset: () => void;
}

/**
 * 手機專用操作列：直式固定在畫面底部（拇指按得到），橫式固定在右欄底部。
 * 電腦版以 CSS 隱藏，改用右側「操作」面板；兩者呼叫同一組動作。
 */
export function MobileDock(p: Props) {
  if (!p.connected) return null;
  const btn = (event: MilestoneEvent, big = false) => (
    <EventButton
      big={big}
      chargeMs={p.chargeMs}
      done={p.milestones[event]}
      enabled={p.canMark(event)}
      event={event}
      key={event}
      onClick={() => p.onMark(event)}
      suggested={p.suggested === event}
    />
  );

  let body: ReactNode = null;
  if (p.state === 'IDLE') {
    body = (
      <button className="primary huge" onClick={p.onStart} type="button">
        開始監測
      </button>
    );
  } else if (p.state === 'PREHEAT') {
    body = btn('CHARGE', true);
  } else if (p.state === 'ROASTING') {
    body = (
      <>
        {p.suggestedTp && p.chargeMs !== null && p.milestones.TP === undefined && (
          <p className="tp-suggest">
            最低回溫 {p.suggestedTp.value.toFixed(1)}°C（{formatClock(p.suggestedTp.t_ms - p.chargeMs)}）
          </p>
        )}
        <div className="dock-events">{ROAST_EVENTS.map((e) => btn(e))}</div>
        {btn('DROP', true)}
      </>
    );
  } else if (p.state === 'COOLING') {
    body = btn('COOL_END', true);
  } else if (p.state === 'DONE') {
    body = (
      <div className="dock-row">
        {p.recorder.canSave && !p.recorder.saved && (
          <button className="huge save-btn" onClick={p.recorder.save} type="button">
            儲存紀錄
          </button>
        )}
        <button className="primary huge" onClick={p.onReset} type="button">
          結束本批次
        </button>
      </div>
    );
  }
  if (body === null) return null;

  return (
    <div className={`dock dock-${p.state.toLowerCase()}`} role="region" aria-label="快捷按鈕">
      {body}
    </div>
  );
}
