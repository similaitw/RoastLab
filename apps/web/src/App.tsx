import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { EventName, MilestoneEvent } from '@roastlab/protocol';
import { applyEvent } from '@roastlab/roast-engine';
import { Chart } from './Chart';
import { deriveView, formatClock, lastSettings, nextSuggested, phaseProgress } from './derive';
import { EVENT_KEYS, EVENT_LABEL, FAULT_LABEL, STATE_LABEL } from './labels';
import { loadPrefs, savePrefs, seriesVisibility, type Prefs } from './prefs';
import { ActionPanel } from './components/ActionPanel';
import { DevicePanel, EventLog, PhasePanel } from './components/InfoPanels';
import { SettingsSheet } from './components/SettingsSheet';
import { DemoBar } from './components/DemoBar';
import { SerialBar } from './components/SerialBar';
import { MobileDock } from './components/MobileDock';

const SMOOTHING_LABEL = { ema: 'EMA', sma: 'SMA', median: '中位數' } as const;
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
  document.documentElement.dataset.theme = theme;
  return theme;
}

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

/** 直式手機：讓曲線剛好填滿「讀數下方到底部操作列上方」的空間，不被操作列蓋住。 */
const PORTRAIT_PHONE = '(max-width: 600px) and (orientation: portrait), (max-width: 600px) and (min-height: 541px)';

function useFitChartToScreen(app: HTMLDivElement | null) {
  useEffect(() => {
    if (!app || typeof ResizeObserver === 'undefined') return;
    const mq = matchMedia(PORTRAIT_PHONE);
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const chart = app.querySelector<HTMLElement>('.chart');
        if (!mq.matches || !chart) {
          app.style.removeProperty('--chart-h');
          return;
        }
        const top = chart.getBoundingClientRect().top + window.scrollY;
        const dock = app.querySelector<HTMLElement>('.dock');
        const dockH = dock ? dock.getBoundingClientRect().height : 0;
        // 用 clientHeight（網址列顯示時的高度），捲動時網址列收合也不會讓曲線跳動
        const h = document.documentElement.clientHeight - top - dockH - 18;
        app.style.setProperty('--chart-h', `${Math.round(Math.max(200, Math.min(560, h)))}px`);
      });
    };
    const ro = new ResizeObserver(fit);
    const observeAll = () => {
      ro.disconnect();
      for (const el of Array.from(app.children)) if (el.tagName !== 'MAIN') ro.observe(el);
      fit();
    };
    observeAll();
    const mo = new MutationObserver(observeAll);
    mo.observe(app, { childList: true });
    let lastW = window.innerWidth;
    const onResize = () => {
      // 只在轉向或寬度改變時重算，避免網址列收合造成跳動
      if (window.innerWidth !== lastW) {
        lastW = window.innerWidth;
        fit();
      }
    };
    window.addEventListener('resize', onResize);
    mq.addEventListener('change', fit);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener('resize', onResize);
      mq.removeEventListener('change', fit);
    };
  }, [app]);
}

const canFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled === true;

const fmt = (v: number | null | undefined, digits = 1) => (v == null ? '--' : v.toFixed(digits));

interface Toast {
  id: number;
  text: string;
  kind: 'ok' | 'error';
}

export function App({ conn }: { conn: Connection }) {
  const { client, demo, serial } = conn;
  const subscribe = useCallback((cb: () => void) => client.subscribe(cb), [client]);
  const version = useSyncExternalStore(subscribe, () => client.version);

  const serialSubscribe = useCallback((cb: () => void) => (serial ? serial.subscribe(cb) : () => undefined), [serial]);
  const serialSnap = useSyncExternalStore(serialSubscribe, () => serial?.snapshot ?? null);

  const [prefs, setPrefsState] = useState<Prefs>(() => loadPrefs(storage));
  const setPrefs = useCallback((p: Prefs) => {
    setPrefsState(p);
    savePrefs(storage, p);
  }, []);
  const theme = useResolvedTheme(prefs.theme);
  const [appEl, setAppEl] = useState<HTMLDivElement | null>(null);
  useFitChartToScreen(appEl);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const recorder = useRecorder(client, version, (text, kind) => setToast({ id: Date.now(), text, kind }));
  const [pendingStore] = useState(createMemoryStore);
  const store = recorder.store ?? pendingStore;
  const reference = useReference(store, prefs, setPrefs);

  useEffect(() => {
    client.connect();
    return () => {
      client.disconnect();
    };
  }, [client]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast((t) => (t?.id === toast.id ? null : t)), 2500);
    return () => clearTimeout(id);
  }, [toast]);

  const smoothingOpts = useMemo(
    () => ({
      method: prefs.smoothingMethod,
      windowS: prefs.smoothingWindowS,
    }),
    [prefs.smoothingMethod, prefs.smoothingWindowS],
  );

  const view = useMemo(
    () => deriveView(client.samples, client.events, prefs.rorWindowS * 1000, smoothingOpts),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, prefs.rorWindowS, smoothingOpts],
  );

  const status = client.status;
  const state = status?.state ?? 'IDLE';
  const simulated = client.hello?.device.simulated ?? false;
  const connected = client.link === 'open';
  const latest = view.latest;
  const btFault = latest?.faults?.bt ?? (state === 'IDLE' ? serialSnap?.liveFault : undefined);
  const tracker = client.tracker;
  const nowMs = latest?.elapsed_ms ?? 0;
  const roastMs = view.chargeMs === null ? null : (view.milestones.DROP ?? nowMs) - view.chargeMs;
  const progress = phaseProgress(view.milestones, nowMs);
  const suggested = nextSuggested(state, view.milestones);
  const settings = useMemo(() => lastSettings(client.events), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const visible = useMemo(() => seriesVisibility(prefs), [prefs]);
  const monitoring = state === 'PREHEAT' || state === 'ROASTING' || state === 'COOLING';
  const wakeLockOk = useWakeLock(monitoring);

  // 待機且已接上 USB 時，直接於主讀數卡預覽目前即時豆溫
  const displayedBt = state === 'IDLE' && serialSnap?.portState === 'connected' ? serialSnap.liveBt : view.latestBt;

  const markers = useMemo(() => {
    const out: Partial<Record<MilestoneEvent, number>> = {};
    const offset = view.chargeMs ?? 0;
    for (const [k, ms] of Object.entries(view.milestones)) out[k as MilestoneEvent] = (ms - offset) / 1000;
    return out;
  }, [view]);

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

  const smoothingLabel =
    prefs.smoothingMethod === 'none'
      ? '原始值'
      : `${SMOOTHING_LABEL[prefs.smoothingMethod]} ${prefs.smoothingWindowS} 秒`;

  const linkText =
    client.link === 'open'
      ? '已連線'
      : serial && serialSnap?.portState === 'disconnected'
        ? '待連接 USB'
        : client.link === 'connecting'
          ? '連線中'
          : '重連中';

  const dtrText =
    view.metrics.dtrPct !== null
      ? view.metrics.dtrPct.toFixed(1)
      : progress.liveDtrPct !== null
        ? progress.liveDtrPct.toFixed(1)
        : null;

  return (
    <div className={`app state-${state.toLowerCase()}`} ref={setAppEl}>
      <header className="topbar">
        <div className="brand">
          <strong>RoastLab</strong>
          <span className="version-tag">V0.6 BT</span>
          <span className={`state-chip s-${state.toLowerCase()}`} data-testid="roast-state">
            {STATE_LABEL[state]}
          </span>
        </div>
        <div className="top-status">
          {simulated && <span className="badge sim">模擬資料・非實測</span>}
          {btFault && <span className="badge danger">BT {FAULT_LABEL[btFault]}</span>}
          {status && !status.storage.ok && <span className="badge danger">SD 異常</span>}
          {client.pendingCommands > 0 && <span className="badge warn">待確認 {client.pendingCommands}</span>}
          <span className={`badge link link-${client.link}`} data-testid="link-state">
            <i />
            {linkText}
          </span>
          <RecorderControls onOpen={() => setHistoryOpen(true)} recorder={recorder} />
          <button className="icon-btn" onClick={() => setSettingsOpen(true)} type="button" aria-label="顯示設定" title="顯示與運算設定">
            ⚙
          </button>
        </div>
      </header>

      {serial && <SerialBar serial={serial} />}
      {demo && <DemoBar demo={demo} />}

      {client.linkError && !demo && !serial && (
        <div className="banner danger">
          無法連線到裝置：{client.linkError}
          <br />
          請改用 <a href="?serial">Web Serial USB 直連</a>，或加上 <a href="?demo">?demo</a> 使用展示模式。
        </div>
      )}

      {monitoring && !wakeLockOk && (
        <p className="banner">此連線無法讓螢幕保持常亮，烘焙時請把裝置的自動鎖定調長。</p>
      )}

      <section className="readouts">
        <div className="readout bt" data-testid="readout-bt">
          <span className="readout-label">BT 豆溫</span>
          {btFault ? (
            <span className="readout-value fault">{FAULT_LABEL[btFault]}</span>
          ) : (
            <span className="readout-value">
              {fmt(displayedBt)}
              <small>°C</small>
            </span>
          )}
          <span className="readout-sub">
            {prefs.smoothingMethod !== 'none' && view.latestRawBt !== null
              ? `原始 ${view.latestRawBt.toFixed(1)}°C · ${smoothingLabel}`
              : `${smoothingLabel} · GPIO27 MAX31855`}
          </span>
        </div>

        <div className="readout ror">
          <span className="readout-label">BT RoR 升溫率</span>
          <span className="readout-value">
            {fmt(view.latestBtRor)}
            <small>°C/min</small>
          </span>
          <span className="readout-sub">{prefs.rorWindowS} 秒線性迴歸</span>
        </div>

        {reference.curve && (
          <ReferenceReadout
            chargeMs={view.chargeMs}
            curve={reference.curve}
            currentBt={btFault ? null : displayedBt}
            dropMs={view.milestones.DROP ?? null}
            nowMs={nowMs}
          />
        )}

        <div className="readout time">
          <span className="readout-label">
            {view.chargeMs === null ? '監測時間' : view.milestones.DROP !== undefined ? '總烘焙時間' : '烘焙時間'}
          </span>
          <span className="readout-value">{formatClock(roastMs ?? nowMs)}</span>
          <span className="readout-sub">{dtrText !== null ? `DTR ${dtrText}%` : '一爆後計算 DTR'}</span>
        </div>
      </section>

      <main className="layout">
        <section className="panel chart-panel">
          <div className="panel-head">
            <h2>即時豆溫曲線</h2>
            <div className="chips" role="group" aria-label="曲線顯示">
              <span className="chip bt on static">
                <i />
                BT
              </span>
              <button
                aria-pressed={visible.btRor}
                className={`chip btRor${visible.btRor ? ' on' : ''}`}
                onClick={() => setPrefs({ ...prefs, showBtRor: !prefs.showBtRor })}
                type="button"
              >
                <i />
                BT RoR
              </button>
              <button className="chip on" onClick={() => setSettingsOpen(true)} title="調整平滑與 RoR 視窗" type="button">
                平滑：{smoothingLabel}
              </button>
              <ReferencePicker reference={reference} store={store} />
            </div>
            {canFullscreen && (
              <button
                className="ghost"
                onClick={() => void document.querySelector('.chart-panel')?.requestFullscreen?.()}
                type="button"
                title="全螢幕"
                aria-label="全螢幕"
              >
                ⛶ <span className="fs-label">全螢幕</span>
              </button>
            )}
          </div>
          <Chart data={view.chart} markers={markers} reference={reference.curve} theme={theme} visible={visible} />
          <p className="chart-hint">
            拖曳可放大時間範圍，雙擊恢復跟隨最新資料。平滑：{smoothingLabel}｜RoR 線性迴歸視窗：{prefs.rorWindowS} 秒。
          </p>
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
            suggestedTp={view.suggestedTp}
          />
        </aside>

        <div className="info">
          <PhasePanel metrics={view.metrics} progress={progress} />
          <EventLog chargeMs={view.chargeMs} events={client.events} />
          <DevicePanel
            duplicates={client.duplicates}
            gaps={tracker?.gaps() ?? []}
            lost={tracker?.lostRanges() ?? []}
            model={client.hello?.device.model ?? null}
            notices={client.notices}
            received={client.received}
          />
        </div>
      </main>

      <MobileDock
        canMark={canMark}
        chargeMs={view.chargeMs}
        connected={connected}
        milestones={view.milestones}
        onMark={mark}
        onReset={() => void client.command('reset')}
        onStart={() => void client.command('start_monitor')}
        recorder={recorder}
        state={state}
        suggested={suggested}
        suggestedTp={view.suggestedTp}
      />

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
