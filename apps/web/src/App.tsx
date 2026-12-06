import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { EventName, MilestoneEvent, RoastState, SensorFault, SettingEvent } from '@roastlab/protocol';
import { applyEvent, ROR_WINDOW_MAX_MS, ROR_WINDOW_MIN_MS } from '@roastlab/roast-engine';
import { formatLcd } from '@roastlab/lcd';
import { Chart } from './Chart';
import { DeviceClient, type SocketLike } from './client';
import { deriveView, formatClock, lcdInput } from './derive';

function wsUrl(): string {
  const param = new URLSearchParams(location.search).get('ws');
  if (param) return param;
  // 開發時連本機模擬器；部署到 ESP32 時由同一主機提供 /ws
  return import.meta.env.DEV ? `ws://${location.hostname}:8765` : `ws://${location.host}/ws`;
}

const client = new DeviceClient(wsUrl(), (url) => new WebSocket(url) as unknown as SocketLike);
const subscribe = (cb: () => void) => client.subscribe(cb);
const getVersion = () => client.version;

const STATE_LABEL: Record<RoastState, string> = {
  IDLE: '待機',
  PREHEAT: '預熱監測',
  ROASTING: '烘焙中',
  COOLING: '冷卻',
  DONE: '完成',
};

const FAULT_LABEL: Record<SensorFault, string> = {
  open: '斷偶',
  short_gnd: '短路',
  short_vcc: '短路',
  no_response: '無回應',
  out_of_range: '超出範圍',
};

const ROAST_BUTTONS: { event: MilestoneEvent; label: string }[] = [
  { event: 'TP', label: '回溫點' },
  { event: 'DRY_END', label: '轉黃' },
  { event: 'FC_START', label: '一爆' },
  { event: 'FC_END', label: '一爆結束' },
  { event: 'SC_START', label: '二爆' },
  { event: 'SC_END', label: '二爆結束' },
  { event: 'DROP', label: '下豆' },
];

const SETTINGS: { event: SettingEvent; label: string; unit: string }[] = [
  { event: 'POWER', label: '火力', unit: '%' },
  { event: 'AIRFLOW', label: '風門', unit: '' },
  { event: 'RPM', label: '轉速', unit: 'rpm' },
];

const EVENT_LABEL: Record<EventName, string> = {
  CHARGE: '入豆',
  TP: '回溫點',
  DRY_END: '轉黃',
  FC_START: '一爆',
  FC_END: '一爆結束',
  SC_START: '二爆',
  SC_END: '二爆結束',
  DROP: '下豆',
  COOL_END: '冷卻完成',
  POWER: '火力',
  AIRFLOW: '風門',
  RPM: '轉速',
};

const useTheme = () => {
  const query = '(prefers-color-scheme: dark)';
  const [dark, setDark] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setDark(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return dark ? 'dark' : 'light';
};

const fmt = (v: number | null | undefined, digits = 1) => (v == null ? '--' : v.toFixed(digits));
const fmtMs = (ms: number | null) => (ms === null ? '未知' : formatClock(ms));

export function App() {
  const version = useSyncExternalStore(subscribe, getVersion);
  const theme = useTheme();
  const [rorWindowS, setRorWindowS] = useState(15);
  const [clockS, setClockS] = useState(0);
  const [settingValues, setSettingValues] = useState<Record<SettingEvent, string>>({ POWER: '', AIRFLOW: '', RPM: '' });

  useEffect(() => {
    client.connect();
    const id = setInterval(() => setClockS((s) => s + 1), 1000);
    return () => {
      clearInterval(id);
      client.disconnect();
    };
  }, []);

  const view = useMemo(
    () => deriveView(client.samples, client.events, rorWindowS * 1000),
    // version 代表 client 內容變動
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, rorWindowS],
  );

  const status = client.status;
  const state = status?.state ?? 'IDLE';
  const simulated = client.hello?.device.simulated ?? false;
  const connected = client.link === 'open';
  const latest = view.latest;
  const faults = latest?.faults ?? {};
  const tracker = client.tracker;
  const gaps = tracker?.gaps() ?? [];
  const lost = tracker?.lostRanges() ?? [];
  const nowMs = latest?.elapsed_ms ?? 0;
  const roastMs = view.chargeMs === null ? null : (view.milestones.DROP ?? nowMs) - view.chargeMs;
  const lcd = formatLcd(lcdInput(view, status, clockS, connected));

  const markers = useMemo(() => {
    const out: Partial<Record<MilestoneEvent, number>> = {};
    const offset = view.chargeMs ?? 0;
    for (const [k, ms] of Object.entries(view.milestones)) out[k as MilestoneEvent] = (ms - offset) / 1000;
    return out;
  }, [view]);

  /** 以引擎預先判斷按鈕是否可用；最終仍由裝置確認。 */
  const canMark = (event: EventName, value: number | null = null) =>
    connected && applyEvent({ state, events: view.timeline }, { event, elapsed_ms: nowMs, value }).ok;

  const mark = (event: EventName, value: number | null = null) => void client.command('mark_event', { event, value });

  const readout = (label: string, cls: string, value: number | null, fault?: SensorFault) => (
    <div className={`readout ${cls}`}>
      <span className="readout-label">{label}</span>
      {fault ? (
        <span className="readout-value fault">{FAULT_LABEL[fault]}</span>
      ) : (
        <span className="readout-value">
          {fmt(value)}
          <small>°C</small>
        </span>
      )}
    </div>
  );

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <strong>RoastLab</strong>
          <span className="state-chip">{STATE_LABEL[state]}</span>
        </div>
        <div className="top-status">
          {simulated && <span className="sim-badge">模擬資料・非實測</span>}
          <span className={`link link-${client.link}`}>
            {client.link === 'open' ? '已連線' : client.link === 'connecting' ? '連線中…' : '已斷線，重連中'}
          </span>
          {status && !status.storage.ok && <span className="warn-chip">SD 異常</span>}
          {client.pendingCommands > 0 && <span className="warn-chip">待確認命令 {client.pendingCommands}</span>}
        </div>
      </header>

      <section className="readouts">
        {readout('BT 豆溫', 'bt', latest?.bt ?? null, faults.bt)}
        {readout('ET 環境', 'et', latest?.et ?? null, faults.et)}
        {readout('XT 排氣', 'xt', latest?.xt ?? null, faults.xt)}
        <div className="readout ror">
          <span className="readout-label">BT RoR</span>
          <span className="readout-value">
            {fmt(view.latestBtRor)}
            <small>°C/min</small>
          </span>
        </div>
        <div className="readout">
          <span className="readout-label">{view.chargeMs === null ? '監測時間' : '烘焙時間'}</span>
          <span className="readout-value">{formatClock(roastMs ?? nowMs)}</span>
        </div>
      </section>

      <main className="layout">
        <section className="panel chart-panel">
          <div className="panel-head">
            <h2>即時曲線</h2>
            <label className="inline">
              RoR 視窗
              <select value={rorWindowS} onChange={(e) => setRorWindowS(Number(e.target.value))}>
                {[5, 10, 15, 20, 30, 45, 60]
                  .filter((s) => s * 1000 >= ROR_WINDOW_MIN_MS && s * 1000 <= ROR_WINDOW_MAX_MS)
                  .map((s) => (
                    <option key={s} value={s}>
                      {s} 秒
                    </option>
                  ))}
              </select>
            </label>
            <button
              className="ghost"
              onClick={() => document.querySelector('.chart-panel')?.requestFullscreen?.()}
              type="button"
            >
              全螢幕
            </button>
          </div>
          <Chart data={view.chart} markers={markers} theme={theme} />
        </section>

        <aside className="side">
          <section className="panel">
            <h2>操作</h2>
            <div className="actions">
              {state === 'IDLE' && (
                <button className="primary" disabled={!connected} onClick={() => void client.command('start_monitor')} type="button">
                  開始監測
                </button>
              )}
              {state === 'PREHEAT' && (
                <button className="primary" disabled={!canMark('CHARGE')} onClick={() => mark('CHARGE')} type="button">
                  入豆
                </button>
              )}
              {state === 'ROASTING' &&
                ROAST_BUTTONS.map((b) => (
                  <button
                    className={b.event === 'DROP' ? 'primary' : undefined}
                    disabled={!canMark(b.event)}
                    key={b.event}
                    onClick={() => mark(b.event)}
                    type="button"
                  >
                    {b.label}
                  </button>
                ))}
              {state === 'COOLING' && (
                <button className="primary" disabled={!canMark('COOL_END')} onClick={() => mark('COOL_END')} type="button">
                  冷卻完成
                </button>
              )}
              {state === 'DONE' && (
                <button className="primary" disabled={!connected} onClick={() => void client.command('reset')} type="button">
                  結束本批次
                </button>
              )}
            </div>
            <div className="settings">
              {SETTINGS.map((s) => {
                const raw = settingValues[s.event];
                const value = raw === '' ? null : Number(raw);
                return (
                  <form
                    className="setting"
                    key={s.event}
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (value !== null && Number.isFinite(value)) mark(s.event, value);
                    }}
                  >
                    <label>
                      {s.label}
                      <input
                        inputMode="decimal"
                        onChange={(e) => setSettingValues((v) => ({ ...v, [s.event]: e.target.value }))}
                        placeholder={s.unit}
                        value={raw}
                      />
                    </label>
                    <button disabled={value === null || !canMark(s.event, value)} type="submit">
                      紀錄
                    </button>
                  </form>
                );
              })}
            </div>
          </section>

          <section className="panel">
            <h2>LCD 1602 預覽</h2>
            <pre className="lcd" aria-label="LCD 顯示內容">
              {lcd[0]}
              {'\n'}
              {lcd[1]}
            </pre>
          </section>

          <section className="panel">
            <h2>階段分析</h2>
            <dl className="metrics">
              <dt>乾燥</dt>
              <dd>{fmtMs(view.metrics.dryingMs)}</dd>
              <dt>梅納</dt>
              <dd>{fmtMs(view.metrics.maillardMs)}</dd>
              <dt>發展</dt>
              <dd>{fmtMs(view.metrics.developmentMs)}</dd>
              <dt>總時間</dt>
              <dd>{fmtMs(view.metrics.totalMs)}</dd>
              <dt>DTR</dt>
              <dd>{view.metrics.dtrPct === null ? '未知' : `${view.metrics.dtrPct.toFixed(1)}%`}</dd>
            </dl>
            <p className="hint">缺少事件時顯示「未知」，不推估。</p>
          </section>

          <section className="panel">
            <h2>事件</h2>
            {client.events.length === 0 ? (
              <p className="hint">尚無事件</p>
            ) : (
              <ol className="event-list">
                {client.events.map((e) => (
                  <li key={e.seq}>
                    <span>{formatClock(view.chargeMs === null ? e.elapsed_ms : e.elapsed_ms - view.chargeMs)}</span>
                    <span>
                      {EVENT_LABEL[e.event]}
                      {e.value !== null && ` ${e.value}`}
                      {e.source === 'auto' && <em> 自動</em>}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="panel">
            <h2>同步</h2>
            <dl className="metrics">
              <dt>已收訊息</dt>
              <dd>{client.received}</dd>
              <dt>重複丟棄</dt>
              <dd>{client.duplicates}</dd>
              <dt>補傳中缺口</dt>
              <dd>{gaps.length === 0 ? '無' : gaps.map(([a, b]) => `${a}–${b}`).join('、')}</dd>
              <dt>確認遺失</dt>
              <dd>{lost.length === 0 ? '無' : lost.map(([a, b]) => `${a}–${b}`).join('、')}</dd>
            </dl>
            {client.notices.length > 0 && (
              <ul className="notices">
                {client.notices.slice(-5).map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </main>
    </div>
  );
}
