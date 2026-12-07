import type { MilestoneEvent } from '@roastlab/protocol';
import { formatClock } from '../derive';
import { EVENT_LABEL } from '../labels';
import { referenceReadout, type ReferenceCurve } from '../reference/curve';

interface Props {
  curve: ReferenceCurve;
  currentBt: number | null;
  chargeMs: number | null;
  nowMs: number;
  dropMs: number | null;
}

const SUB: Record<'waiting-charge' | 'dropped' | 'no-value', string> = {
  'waiting-charge': '入豆後開始比較',
  dropped: '已下豆，停止比較',
  'no-value': '此時間點無法比較（缺值或超出參考範圍）',
};

/** 讀數區：與參考曲線的溫差與下一個參考里程碑倒數。 */
export function ReferenceReadout({ curve, currentBt, chargeMs, nowMs, dropMs }: Props) {
  const r = referenceReadout(curve, { currentBt, chargeMs, nowMs, dropMs });
  // 正負號依顯示的一位小數決定，避免出現「+0.0」
  const shown = r.delta === null ? null : Math.round(r.delta * 10) / 10;
  const sign = shown === null ? '' : shown > 0 ? '+' : shown < 0 ? '−' : '±';
  return (
    <div className="readout ref" data-testid="ref-readout">
      <span className="readout-label">
        與參考差
        {curve.simulated && <span className="tag-sim">模擬</span>}
        {curve.alignment === 'first-sample' && <span title="參考紀錄沒有入豆事件，以第一筆樣本為 0 秒對齊">（首筆對齊）</span>}
      </span>
      <span className="readout-value">
        {shown === null ? '--' : `${sign}${Math.abs(shown).toFixed(1)}`}
        <small>°C</small>
      </span>
      <span className="readout-sub">
        {r.status !== 'ok' && r.status !== 'no-value'
          ? SUB[r.status]
          : r.next
            ? `距參考 ${EVENT_LABEL[r.next.event as MilestoneEvent]} 還有 ${formatClock(r.next.inS * 1000)}`
            : r.status === 'no-value'
              ? SUB['no-value']
              : '參考已無後續里程碑'}
      </span>
    </div>
  );
}
