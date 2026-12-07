import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { Channel, EventName, MilestoneEvent, SensorFault } from '@roastlab/protocol';
import { applyEvent } from '@roastlab/roast-engine';
import { formatLcd } from '@roastlab/lcd';
import { Chart } from './Chart';
import { deriveView, formatClock, lastSettings, lcdInput, nextSuggested, phaseProgress } from './derive';
import { EVENT_KEYS, EVENT_LABEL, FAULT_LABEL, STATE_LABEL } from './labels';
import { loadPrefs, savePrefs, seriesVisibility, type Prefs } from './prefs';
import { ActionPanel } from './components/ActionPanel';
import { DevicePanel, EventLog, PhasePanel } from './components/InfoPanels';
import { SettingsSheet } from './components/SettingsSheet';
import { DemoBar } from './components/DemoBar';
import { HistoryPanel } from './components/HistoryPanel';
import { RecorderControls } from './components/RecorderControls';
import { useRecorder } from './history/useRecorder';
import type { Connection } from './connection';
import { createMemoryStore } from './history/types';
import { useReference } from './reference/useReference';
import { ReferencePicker } from './components/ReferencePicker';
import { ReferenceReadout } from './components/ReferenceReadout';


const storage = (() => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
})();

/** 依偏好與系統設定決定實際主題，寫到 <html data-theme>。 */
function useResolvedTheme(pref: Prefs['theme']): 'light' | 'dark' {
  const query = '(prefers-color-scheme: dark)';
  const [systemDark, setSystemDark] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setSystemDark(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const theme = pref === 'auto' ? (systemDark ? 'dark' : 'light') : pref;
  // 在 render 時就寫入（冪等），讓子元件 Chart 建立時讀到正確的 CSS 色彩變數
  document.documentElement.dataset.theme = theme;
  return theme;
}

/**
 * 烘焙中讓螢幕保持常亮（Screen Wake Lock）。只在 HTTPS 或 localhost 可用；
 * 以 http://IP 連線時瀏覽器不提供，回傳 false 讓介面提示使用者自行調整螢幕逾時。
 */
function useWakeLock(active: boolean): boolean {
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator && window.isSecureContext;
  useEffect(() => {
    if (!active || !supported) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const request = () => {
      navigator.wakeLock
        .request('screen')
        .then((l) => {
          if (cancelled) void l.release();
          else lock = l;
        })
        .catch(() => undefined);
    };
    request();
    // 切到背景會自動釋放，回到前景時重新取得
    const onVisible = () => document.visibilityState === 'visible' && request();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release();
    };
  }, [active, supported]);
  return supported;
}

const canFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled === true;

const fmt = (v: number | null | undefined, digits = 1) => (v == null ? '--' : v.toFixed(digits));

interface Toast {
  id: number;
  text: string;
  kind: 'ok' | 'error';
}

export function App({ conn }: { conn: Connection }) {
  const { client, demo } = conn;
  const subscribe = useCallback((cb: () => void) => client.subscribe(cb), [client]);
  const version = useSyncExternalStore(subscribe, () => client.version);
  const [prefs, setPrefsState] = useState<Prefs>(() => loadPrefs(storage));
  const setPrefs = useCallback((p: Prefs) => {
    setPrefsState(p);
    savePrefs(storage, p);
  }, []);
  const theme = useResolvedTheme(prefs.theme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [clockS, setClockS] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const recorder = useRecorder(client, version, (text, kind) => setToast({ id: Date.now(), text, kind }));
  // IndexedDB 開啟前先用空的記憶體 store，開好後參考曲線改讀同一個紀錄儲存
  const [pendingStore] = useState(createMemoryStore);
  const store = recorder.store ?? pendingStore;
  const reference = useReference(store, prefs, setPrefs);

  useEffect(() => {
    client.connect();
    const id = setInterval(() => setClockS((s) => s + 1), 1000);
    return () => {
      clearInterval(id);
      client.disconnect();
    };
  }, [client]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast((t) => (t?.id === toast.id ? null : t)), 2500);
    return () => clearTimeout(id);
  }, [toast]);

  const view = useMemo(
    () => deriveView(client.samples, client.events, prefs.rorWindowS * 1000),
    // version 代表 client 內容變動
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, prefs.rorWindowS],
  );

  const status = client.status;
  const state = status?.state ?? 'IDLE';
  const simulated = client.hello?.device.simulated ?? false;
  const connected = client.link === 'open';
  const latest = view.latest;
  const enabled: Record<Channel, boolean> = { bt: true, et: prefs.channels.et, xt: prefs.channels.xt };
  // 關閉的通道不顯示故障警示
  const faults: Partial<Record<Channel, SensorFault>> = {};
  for (const [ch, f] of Object.entries(latest?.faults ?? {})) if (enabled[ch as Channel]) faults[ch as Channel] = f;
  const tracker = client.tracker;
  const nowMs = latest?.elapsed_ms ?? 0;
  const roastMs = view.chargeMs === null ? null : (view.milestones.DROP ?? nowMs) - view.chargeMs;
  const lcd = formatLcd(lcdInput(view, status, clockS, connected, prefs.channels));
  const progress = phaseProgress(view.milestones, nowMs);
  const suggested = nextSuggested(state, view.milestones);
  const settings = useMemo(() => lastSettings(client.events), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const visible = useMemo(() => seriesVisibility(prefs), [prefs]);
  const monitoring = state === 'PREHEAT' || state === 'ROASTING' || state === 'COOLING';
  const wakeLockOk = useWakeLock(monitoring);

  const markers = useMemo(() => {
    const out: Partial<Record<MilestoneEvent, number>> = {};
    const offset = view.chargeMs ?? 0;
    for (const [k, ms] of Object.entries(view.milestones)) out[k as MilestoneEvent] = (ms - offset) / 1000;
    return out;
  }, [view]);

  /** 以引擎預先判斷按鈕是否可用；最終仍由裝置確認。 */
  const canMark = (event: EventName, value: number | null = null) =>
    connected && applyEvent({ state, events: view.timeline }, { event, elapsed_ms: nowMs, value }).ok;

  const mark = (event: EventName, value: number | null = null) => {
    void client.command('mark_event', { event, value }).then((ack) => {
      const label = `${EVENT_LABEL[event]}${value !== null ? ` ${value}` : ''}`;
      setToast(
        ack.ok
          ? { id: Date.now(), kind: 'ok', text: `已記錄 ${label}` }
          : { id: Date.now(), kind: 'error', text: `${label} 未記錄：${ack.error ?? '未知原因'}` },
      );
    });
  };

  // 筆電鍵盤快捷鍵
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.closest('dialog'))) return;
      const key = e.key.toUpperCase();
      const event = (Object.entries(EVENT_KEYS) as [MilestoneEvent, string][]).find(([, k]) => k === key)?.[0];
      if (event && canMark(event)) {
        e.preventDefault();
        mark(event);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const readout = (ch: Channel, label: string, value: number | null) => {
    const fault = faults[ch];
    return (
      <div className={`readout ${ch}`} data-testid={`readout-${ch}`} key={ch}>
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
  };

  const chip = (key: 'et' | 'xt' | 'btRor' | 'etRor', label: string) => {
    const on = visible[key];
    const disabled = key === 'etRor' && !prefs.channels.et;
    const toggle = () => {
      if (key === 'et' || key === 'xt') setPrefs({ ...prefs, channels: { ...prefs.channels, [key]: !prefs.channels[key] } });
      else if (key === 'btRor') setPrefs({ ...prefs, ror: { ...prefs.ror, bt: !prefs.ror.bt } });
      else setPrefs({ ...prefs, ror: { ...prefs.ror, et: !prefs.ror.et } });
    };
    return (
      <button aria-pressed={on} className={`chip ${key}${on ? ' on' : ''}`} disabled={disabled} key={key} onClick={toggle} type="button">
        <i />
        {label}
      </button>
    );
  };

  const faultEntries = Object.entries(faults) as [Channel, SensorFault][];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <strong>RoastLab</strong>
          <span className={`state-chip s-${state.toLowerCase()}`} data-testid="roast-state">{STATE_LABEL[state]}</span>
        </div>
        <div className="top-status">
          {simulated && <span className="badge sim">模擬資料・非實測</span>}
          {faultEntries.map(([ch, f]) => (
            <span className="badge danger" key={ch}>
              {ch.toUpperCase()} {FAULT_LABEL[f]}
            </span>
          ))}
          {status && !status.storage.ok && <span className="badge danger">SD 異常</span>}
          {client.pendingCommands > 0 && <span className="badge warn">待確認 {client.pendingCommands}</span>}
          <span className={`badge link link-${client.link}`} data-testid="link-state">
            <i />
            {client.link === 'open' ? '已連線' : client.link === 'connecting' ? '連線中' : '重連中'}
          </span>
          <RecorderControls onOpen={() => setHistoryOpen(true)} recorder={recorder} />
          <button className="icon-btn" onClick={() => setSettingsOpen(true)} type="button" aria-label="顯示設定" title="顯示設定">
            ⚙
          </button>
        </div>
      </header>

      {demo && <DemoBar demo={demo} />}

      {client.linkError && !demo && (
        <div className="banner danger">
          無法連線到裝置：{client.linkError}
          <br />
          HTTPS 網頁不能連不加密的 ws:// 位址。請直接開啟裝置提供的網頁、改用 wss://，或加上 <a href="?demo">?demo</a> 使用展示模式。
        </div>
      )}

      {monitoring && !wakeLockOk && (
        <p className="banner">此連線無法讓螢幕保持常亮，烘焙時請把手機的自動鎖定調長，或保持觸碰螢幕。</p>
      )}

      <section className="readouts">
        {readout('bt', 'BT 豆溫', latest?.bt ?? null)}
        <div className="readout ror">
          <span className="readout-label">BT RoR</span>
          <span className="readout-value">
            {fmt(view.latestBtRor)}
            <small>°C/min</small>
          </span>
        </div>
        {reference.curve && (
          <ReferenceReadout
            chargeMs={view.chargeMs}
            curve={reference.curve}
            currentBt={faults.bt ? null : (latest?.bt ?? null)}
            dropMs={view.milestones.DROP ?? null}
            nowMs={nowMs}
          />
        )}
        {prefs.channels.et && readout('et', 'ET 環境', latest?.et ?? null)}
        {prefs.channels.xt && readout('xt', 'XT 排氣', latest?.xt ?? null)}
        <div className="readout time">
          <span className="readout-label">{view.chargeMs === null ? '監測時間' : view.milestones.DROP !== undefined ? '總烘焙時間' : '烘焙時間'}</span>
          <span className="readout-value">{formatClock(roastMs ?? nowMs)}</span>
        </div>
      </section>

      <main className="layout">
        <section className="panel chart-panel">
          <div className="panel-head">
            <h2>即時曲線</h2>
            <div className="chips" role="group" aria-label="曲線顯示">
              <span className="chip bt on static">
                <i />
                BT
              </span>
              {chip('et', 'ET')}
              {chip('xt', 'XT')}
              {chip('btRor', 'BT RoR')}
              {chip('etRor', 'ET RoR')}
              <ReferencePicker reference={reference} store={store} />
            </div>
            {canFullscreen && (
              <button
                className="ghost"
                onClick={() => void document.querySelector('.chart-panel')?.requestFullscreen?.()}
                type="button"
                title="全螢幕"
              >
                ⛶ 全螢幕
              </button>
            )}
          </div>
          <Chart data={view.chart} markers={markers} reference={reference.curve} theme={theme} visible={visible} />
          <p className="chart-hint">拖曳可放大時間範圍，雙擊恢復跟隨最新資料。RoR 視窗 {prefs.rorWindowS} 秒。</p>
        </section>

        <aside className="side">
          <ActionPanel
            canMark={canMark}
            chargeMs={view.chargeMs}
            connected={connected}
            lastSettings={settings}
            milestones={view.milestones}
            onMark={mark}
            onReset={() => void client.command('reset')}
            onStart={() => void client.command('start_monitor')}
            state={state}
            suggested={suggested}
          />
        </aside>

        <div className="info">
          <PhasePanel metrics={view.metrics} progress={progress} />
          <EventLog chargeMs={view.chargeMs} events={client.events} />
          <DevicePanel
            duplicates={client.duplicates}
            gaps={tracker?.gaps() ?? []}
            lcd={lcd}
            lost={tracker?.lostRanges() ?? []}
            notices={client.notices}
            received={client.received}
          />
        </div>
      </main>

      {suggested && canMark(suggested) && (
        <div className="dock">
          <button className={`primary huge${suggested === 'DROP' ? ' drop' : ''}`} onClick={() => mark(suggested)} type="button">
            {EVENT_LABEL[suggested]}
          </button>
          {state === 'ROASTING' && suggested !== 'DROP' && (
            <button className="huge drop-outline" disabled={!canMark('DROP')} onClick={() => mark('DROP')} type="button">
              下豆
            </button>
          )}
        </div>
      )}

      {toast && (
        <div className={`toast ${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}

      <HistoryPanel
        onClose={() => setHistoryOpen(false)}
        open={historyOpen}
        persistent={recorder.persistent}
        revision={recorder.revision}
        store={recorder.store}
        theme={theme}
      />
      <SettingsSheet onChange={setPrefs} onClose={() => setSettingsOpen(false)} open={settingsOpen} prefs={prefs} />
    </div>
  );
}
