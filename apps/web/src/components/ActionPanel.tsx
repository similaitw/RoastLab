import { useState } from 'react';
import type { EventName, MilestoneEvent, RoastState, SettingEvent } from '@roastlab/protocol';
import { formatClock } from '../derive';
import { EVENT_KEYS, EVENT_LABEL, ROAST_EVENTS, SETTINGS, type SettingDef } from '../labels';

interface Props {
  state: RoastState;
  connected: boolean;
  chargeMs: number | null;
  milestones: Partial<Record<MilestoneEvent, number>>;
  suggested: MilestoneEvent | null;
  suggestedTp: { t_ms: number; value: number } | null;
  lastSettings: Partial<Record<SettingEvent, number>>;
  canMark: (event: EventName, value?: number | null) => boolean;
  onMark: (event: EventName, value?: number | null) => void;
  onStart: () => void;
  onReset: () => void;
}

export function EventButton(props: {
  event: MilestoneEvent;
  done: number | undefined;
  chargeMs: number | null;
  suggested: boolean;
  enabled: boolean;
  big?: boolean;
  onClick: () => void;
}) {
  const { event, done, chargeMs, suggested, enabled, big, onClick } = props;
  const key = EVENT_KEYS[event];
  const cls = ['ev-btn', done !== undefined && 'done', suggested && 'suggested', big && 'big', event === 'DROP' && 'drop']
    .filter(Boolean)
    .join(' ');
  return (
    <button className={cls} disabled={!enabled} onClick={onClick} type="button" aria-keyshortcuts={key}>
      <span className="ev-name">{EVENT_LABEL[event]}</span>
      <span className="ev-sub">
        {done !== undefined ? `✓ ${formatClock(chargeMs === null ? done : done - chargeMs)}` : suggested ? '下一步' : ' '}
      </span>
      {key && <kbd>{key}</kbd>}
    </button>
  );
}

function SettingRow({
  def,
  last,
  enabled,
  onRecord,
}: {
  def: SettingDef;
  last: number | undefined;
  enabled: (v: number) => boolean;
  onRecord: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string>('');
  const base = draft === '' ? (last ?? null) : Number(draft);
  const value = base !== null && Number.isFinite(base) ? base : null;
  const clamp = (v: number) => Math.max(def.min, def.max === null ? v : Math.min(def.max, v));
  const bump = (d: number) => setDraft(String(clamp((value ?? def.min) + d)));
  const changed = value !== null && value !== last;
  return (
    <form
      className="setting"
      onSubmit={(e) => {
        e.preventDefault();
        if (value !== null && enabled(value)) {
          onRecord(value);
          setDraft('');
        }
      }}
    >
      <span className="setting-label">
        {def.label}
        <small>{last === undefined ? '未紀錄' : `目前 ${last}${def.unit}`}</small>
      </span>
      <div className="stepper">
        <button type="button" onClick={() => bump(-def.step)} aria-label={`${def.label}減少`}>
          −
        </button>
        <input
          inputMode="decimal"
          value={draft === '' ? (last ?? '') : draft}
          placeholder={def.unit || '數值'}
          onChange={(e) => setDraft(e.target.value)}
          aria-label={def.label}
        />
        <button type="button" onClick={() => bump(def.step)} aria-label={`${def.label}增加`}>
          +
        </button>
      </div>
      <button className={changed ? 'record changed' : 'record'} disabled={value === null || !enabled(value)} type="submit">
        紀錄
      </button>
    </form>
  );
}

export function ActionPanel(p: Props) {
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

  return (
    <section className="panel action-panel" aria-label="操作">
      <div className="panel-head">
        <h2>操作</h2>
      </div>
      {/* 手機改由底部操作列顯示這些主要按鈕（見 MobileDock），這裡在手機上隱藏 */}
      <div className="action-main">
        {p.state === 'IDLE' && (
          <button className="primary huge" disabled={!p.connected} onClick={p.onStart} type="button">
            開始監測
          </button>
        )}
        {p.state === 'PREHEAT' && (
          <>
            <p className="hint">預熱中，豆子入鍋時按「入豆」開始計時。</p>
            {btn('CHARGE', true)}
          </>
        )}
        {p.state === 'ROASTING' && (
          <>
            {p.suggestedTp && p.chargeMs !== null && p.milestones.TP === undefined && (
              <p className="tp-suggest">
                偵測到最低回溫：{p.suggestedTp.value.toFixed(1)}°C（{formatClock(p.suggestedTp.t_ms - p.chargeMs)}）
              </p>
            )}
            <div className="ev-grid">{ROAST_EVENTS.map((e) => btn(e))}</div>
            {btn('DROP', true)}
          </>
        )}
        {p.state === 'COOLING' && btn('COOL_END', true)}
        {p.state === 'DONE' && (
          <button className="primary huge" disabled={!p.connected} onClick={p.onReset} type="button">
            結束本批次
          </button>
        )}
      </div>
      {(p.state === 'PREHEAT' || p.state === 'ROASTING' || p.state === 'COOLING') && (
        <div className="settings">
          {SETTINGS.map((def) => (
            <SettingRow
              def={def}
              enabled={(v) => p.canMark(def.event, v)}
              key={def.event}
              last={p.lastSettings[def.event]}
              onRecord={(v) => p.onMark(def.event, v)}
            />
          ))}
        </div>
      )}
      {!p.connected && <p className="hint warn">未連線：按鈕暫停，請先連接 ESP32 USB 或等待重連。</p>}
    </section>
  );
}
