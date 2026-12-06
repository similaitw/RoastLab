import { describe, expect, it } from 'vitest';
import {
  parseMessage,
  RecordDeduper,
  type Command,
  type Message,
  type RecordMessage,
  type Sample,
} from '@roastlab/protocol';
import { computeMetrics, rorAt } from '@roastlab/roast-engine';
import { runDemo, VirtualDevice, type Fault } from '../src';

const samples = (ms: readonly Message[]) => ms.filter((m): m is Sample => m.type === 'sample');
const records = (ms: readonly Message[]) =>
  ms.filter((m): m is RecordMessage => m.type === 'sample' || m.type === 'event');

let reqId = 0;
function command(device: VirtualDevice, action: Command['action'], params: Record<string, unknown> = {}, request_id = `t-${++reqId}`) {
  return device.receive({ v: 1, type: 'command', request_id, session_id: device.currentSessionId, action, params });
}

function started(options: ConstructorParameters<typeof VirtualDevice>[0] = {}) {
  const d = new VirtualDevice(options);
  command(d, 'start_monitor');
  return d;
}

describe('VirtualDevice', () => {
  it('hello 明確標示為模擬資料', () => {
    expect(new VirtualDevice().hello().device.simulated).toBe(true);
  });

  it('相同種子輸出完全相同；不同種子不同', () => {
    const a = JSON.stringify(runDemo(new VirtualDevice({ seed: 3 })));
    expect(JSON.stringify(runDemo(new VirtualDevice({ seed: 3 })))).toBe(a);
    expect(JSON.stringify(runDemo(new VirtualDevice({ seed: 4 })))).not.toBe(a);
  });

  it('推進切分方式不影響結果', () => {
    const a = started();
    const b = started();
    const outA = a.advance(10_000);
    const outB: Message[] = [];
    for (let i = 0; i < 100; i++) outB.push(...b.advance(i % 2 === 0 ? 30 : 170));
    expect(outB).toEqual(outA);
  });

  it('所有輸出皆通過協定驗證，序號連續', () => {
    const out = runDemo(new VirtualDevice());
    for (const m of out) expect(parseMessage(m).ok, JSON.stringify(m)).toBe(true);
    const seqs = records(out).map((r) => r.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i));
  });

  it('示範批次走完全部狀態，指標落在合理範圍', () => {
    const out = runDemo(new VirtualDevice({ seed: 7 }));
    const events = out.filter((m) => m.type === 'event');
    expect(events.map((e) => e.event)).toEqual(['CHARGE', 'POWER', 'TP', 'DRY_END', 'FC_START', 'POWER', 'DROP', 'COOL_END']);
    const m = computeMetrics({ events });
    expect(m.totalMs!).toBeGreaterThan(7 * 60_000);
    expect(m.totalMs!).toBeLessThan(14 * 60_000);
    expect(m.dtrPct!).toBeGreaterThan(10);
    expect(m.dtrPct!).toBeLessThan(30);
    // 一爆後 RoR 低於乾燥期
    const pts = samples(out).map((s) => ({ t_ms: s.elapsed_ms, value: s.bt }));
    const t = (name: string) => events.find((e) => e.event === name)!.elapsed_ms;
    expect(rorAt(pts, t('DROP'))!).toBeLessThan(rorAt(pts, t('DRY_END'))!);
  });

  it('未開始批次不送樣本', () => {
    expect(samples(new VirtualDevice().advance(5_000))).toHaveLength(0);
  });
});

describe('命令與冪等', () => {
  it('同一 request_id 重送只執行一次，回覆 replayed', () => {
    const d = started();
    d.advance(1_000);
    const first = command(d, 'mark_event', { event: 'CHARGE' }, 'dup-1');
    const again = command(d, 'mark_event', { event: 'CHARGE' }, 'dup-1');
    expect(first.replies[0]).toMatchObject({ ok: true, replayed: false });
    expect(again.replies[0]).toMatchObject({ ok: true, replayed: true, event_seq: (first.replies[0] as { event_seq: number }).event_seq });
    expect(again.broadcast).toHaveLength(0);
    expect(d.state).toBe('ROASTING');
  });

  it('不合法事件回覆失敗且不產生紀錄', () => {
    const d = started();
    const r = command(d, 'mark_event', { event: 'FC_START' });
    expect(r.replies[0]).toMatchObject({ ok: false, event_seq: null });
    expect(command(d, 'mark_event', { event: 'BOGUS' }).replies[0]).toMatchObject({ ok: false });
  });

  it('批次不符拒絕', () => {
    const d = started();
    const r = d.receive({ v: 1, type: 'command', request_id: 'x', session_id: 'other', action: 'mark_event', params: { event: 'CHARGE' } });
    expect(r.replies[0]).toMatchObject({ ok: false });
  });

  it('版本不符與格式錯誤回 error', () => {
    const d = new VirtualDevice();
    expect(d.receive({ v: 2, type: 'command' }).replies[0]).toMatchObject({ type: 'error', code: 'unsupported_version' });
    expect(d.receive('garbage').replies[0]).toMatchObject({ type: 'error', code: 'invalid_message' });
  });
});

describe('故障注入', () => {
  it('XT 斷偶：XT 為 null 並附故障碼，BT/ET 不受影響', () => {
    const fault: Fault = { kind: 'sensor', channel: 'xt', fault: 'open', from_ms: 2_000, to_ms: 4_000 };
    const d = started({ faults: [fault] });
    const out = samples(d.advance(6_000));
    const during = out.filter((s) => s.elapsed_ms >= 2_000 && s.elapsed_ms < 4_000);
    expect(during.length).toBeGreaterThan(0);
    for (const s of during) {
      expect(s.xt).toBeNull();
      expect(s.faults).toEqual({ xt: 'open' });
      expect(s.bt).not.toBeNull();
      expect(s.et).not.toBeNull();
    }
    expect(out.find((s) => s.elapsed_ms === 5_000)?.xt).not.toBeNull();
  });

  it('傳輸中斷後由補傳取回全部資料，去重後無缺口', () => {
    const d = started({ faults: [{ kind: 'transport_drop', from_ms: 3_000, to_ms: 6_000 }] });
    const dedupe = new RecordDeduper();
    const live = records(d.advance(10_000));
    live.forEach((r) => dedupe.accept(r));
    const tracker = dedupe.tracker({ boot_id: d.bootId, session_id: d.currentSessionId! });
    expect(tracker.gaps().length).toBe(1);

    const { replies } = d.receive({
      v: 1,
      type: 'history_request',
      request_id: 'h1',
      boot_id: d.bootId,
      session_id: d.currentSessionId,
      after_seq: tracker.afterSeq,
    });
    for (const m of replies) if (m.type === 'history_chunk') m.records.forEach((r) => dedupe.accept(r));
    expect(replies.at(-1)).toMatchObject({ type: 'history_end', missing: [] });
    expect(tracker.gaps()).toEqual([]);
    expect(tracker.afterSeq).toBe(tracker.lastSeen);
  });

  it('SD 失敗且傳輸中斷：補傳明確回報遺失區間，status 顯示儲存異常', () => {
    const d = started({
      faults: [
        { kind: 'storage_failure', from_ms: 2_000, to_ms: 3_000 },
        { kind: 'transport_drop', from_ms: 2_000, to_ms: 3_000 },
      ],
    });
    const out = d.advance(2_500);
    expect(out.some((m) => m.type === 'status' && m.storage.ok === false)).toBe(false); // status 每 5 秒一次
    expect(d.status().storage).toEqual({ ok: false, free_bytes: null });
    d.advance(2_500);
    const { replies } = d.receive({ v: 1, type: 'history_request', request_id: 'h2', boot_id: d.bootId, session_id: d.currentSessionId, after_seq: -1 });
    const end = replies.at(-1);
    expect(end).toMatchObject({ type: 'history_end', missing: [[4, 5]] });
  });

  it('重複與亂序：去重器只保留一次，最終無缺口', () => {
    const d = started({
      faults: [
        { kind: 'duplicate', from_ms: 1_000, to_ms: 3_000 },
        { kind: 'reorder', from_ms: 3_000, to_ms: 5_000 },
      ],
    });
    const live = records(d.advance(8_000));
    const dedupe = new RecordDeduper();
    const fresh = live.filter((r) => dedupe.accept(r));
    expect(live.length).toBeGreaterThan(fresh.length);
    expect(fresh.map((r) => r.seq).sort((a, b) => a - b)).toEqual(fresh.map((_, i) => i));
    const seqs = live.map((r) => r.seq);
    expect(seqs.some((s, i) => i > 0 && s < seqs[i - 1]!)).toBe(true);
  });

  it('未知批次的補傳請求回 error', () => {
    const d = started();
    const { replies } = d.receive({ v: 1, type: 'history_request', request_id: 'h3', boot_id: 'other', session_id: 's', after_seq: -1 });
    expect(replies[0]).toMatchObject({ type: 'error', code: 'unknown_session', request_id: 'h3' });
  });
});
