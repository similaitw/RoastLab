import type { Event } from '@roastlab/protocol';
import type { RoastMetrics } from '@roastlab/roast-engine';
import { formatClock, type PhaseProgress } from '../derive';
import { EVENT_LABEL } from '../labels';

const fmtMs = (ms: number | null) => (ms === null ? '未知' : formatClock(ms));

export function PhasePanel({ progress, metrics }: { progress: PhaseProgress; metrics: RoastMetrics }) {
  const total = progress.totalMs ?? 0;
  return (
    <section className="panel">
      <h2>階段</h2>
      {progress.segments.length === 0 ? (
        <p className="hint">入豆後開始計算。</p>
      ) : (
        <>
          <div className="phase-bar" role="img" aria-label="階段比例">
            {progress.segments.map((s) => (
              <div
                className={`phase ${s.key}${s.active ? ' active' : ''}`}
                key={s.key}
                style={{ flexGrow: total > 0 ? s.ms / total : 1 }}
                title={`${s.label} ${formatClock(s.ms)}`}
              >
                <span>{s.label}</span>
              </div>
            ))}
          </div>
          <div className="phase-legend">
            {progress.segments.map((s) => (
              <span key={s.key} className={s.key}>
                {s.label} <b>{formatClock(s.ms)}</b>
                {total > 0 && <small> {((s.ms / total) * 100).toFixed(0)}%</small>}
              </span>
            ))}
          </div>
        </>
      )}
      <dl className="metrics">
        <dt>總時間</dt>
        <dd>{fmtMs(metrics.totalMs)}</dd>
        <dt>DTR</dt>
        <dd>
          {metrics.dtrPct !== null
            ? `${metrics.dtrPct.toFixed(1)}%`
            : progress.liveDtrPct !== null
              ? `${progress.liveDtrPct.toFixed(1)}%（進行中）`
              : '未知'}
        </dd>
      </dl>
      <p className="hint">缺少事件時顯示「未知」，不推估。</p>
    </section>
  );
}

export function EventLog({ events, chargeMs }: { events: readonly Event[]; chargeMs: number | null }) {
  return (
    <section className="panel">
      <h2>事件紀錄</h2>
      {events.length === 0 ? (
        <p className="hint">尚無事件</p>
      ) : (
        <ol className="event-list">
          {[...events].reverse().map((e) => (
            <li key={e.seq}>
              <time>{formatClock(chargeMs === null ? e.elapsed_ms : e.elapsed_ms - chargeMs)}</time>
              <span>
                {EVENT_LABEL[e.event]}
                {e.value !== null && <b> {e.value}</b>}
              </span>
              {e.source === 'auto' && <em>自動</em>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function DevicePanel(props: {
  lcd: [string, string];
  received: number;
  duplicates: number;
  gaps: Array<[number, number]>;
  lost: Array<[number, number]>;
  notices: readonly string[];
}) {
  const ranges = (r: Array<[number, number]>) => (r.length === 0 ? '無' : r.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join('、'));
  return (
    <section className="panel">
      <h2>裝置</h2>
      <pre className="lcd" aria-label="LCD 1602 預覽">
        {props.lcd[0]}
        {'\n'}
        {props.lcd[1]}
      </pre>
      <dl className="metrics compact">
        <dt>已收訊息</dt>
        <dd>{props.received}</dd>
        <dt>重複丟棄</dt>
        <dd>{props.duplicates}</dd>
        <dt>補傳中缺口</dt>
        <dd>{ranges(props.gaps)}</dd>
        <dt>確認遺失</dt>
        <dd>{ranges(props.lost)}</dd>
      </dl>
      {props.notices.length > 0 && (
        <ul className="notices">
          {props.notices.slice(-3).map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
