import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CommandLedger,
  NdjsonDecoder,
  SequenceTracker,
  encodeLine,
  validateMessage,
  type CommandMessage,
  type SampleMessage,
} from '../src/index.ts';

const sample = (seq: number, extra: Partial<SampleMessage> = {}): SampleMessage => ({
  v: 1,
  type: 'sample',
  session_id: 's1',
  boot_id: 'b1',
  seq,
  elapsed_ms: seq * 500,
  bt: 100,
  et: 200,
  xt: null,
  ...extra,
});

describe('validateMessage', () => {
  it('接受 PROTOCOL.md 範例樣本', () => {
    const r = validateMessage({ v: 1, type: 'sample', session_id: 'demo', boot_id: 'boot-1', seq: 42, elapsed_ms: 42000, bt: 125.25, et: 190.5, xt: null, faults: { xt: 'open' } });
    assert.equal(r.ok, true);
  });

  it('拒絕不同協定版本', () => {
    const r = validateMessage({ ...sample(0), v: 2 });
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.errors[0]! : '', /版本不符/);
  });

  it('通道缺漏不可視為 0：必須明確為 null', () => {
    const { xt: _omit, ...rest } = sample(0);
    const r = validateMessage(rest);
    assert.equal(r.ok, false);
  });

  it('拒絕字串、NaN 等非數值溫度', () => {
    assert.equal(validateMessage({ ...sample(0), bt: '100' }).ok, false);
    assert.equal(validateMessage({ ...sample(0), bt: Number.NaN }).ok, false);
  });

  it('有故障碼的通道溫度必須為 null', () => {
    assert.equal(validateMessage({ ...sample(0), bt: 0, faults: { bt: 'open' } }).ok, false);
    assert.equal(validateMessage({ ...sample(0), bt: null, faults: { bt: 'open' } }).ok, true);
  });

  it('拒絕超出 K 型範圍的溫度與負序號', () => {
    assert.equal(validateMessage({ ...sample(0), et: 2000 }).ok, false);
    assert.equal(validateMessage({ ...sample(0), seq: -1 }).ok, false);
  });

  it('驗證 history_chunk 內每筆項目', () => {
    assert.equal(validateMessage({ v: 1, type: 'history_chunk', request_id: 'r', items: [sample(1)] }).ok, true);
    assert.equal(validateMessage({ v: 1, type: 'history_chunk', request_id: 'r', items: [{ ...sample(1), bt: 'x' }] }).ok, false);
  });

  it('不修改原始物件', () => {
    const raw = sample(3);
    const copy = structuredClone(raw);
    validateMessage(raw);
    assert.deepEqual(raw, copy);
  });
});

describe('NdjsonDecoder', () => {
  it('跨分段重組，含多位元組 UTF-8 被切斷', () => {
    const d = new NdjsonDecoder();
    const bytes = new TextEncoder().encode(encodeLine({ note: '咖啡' }) + encodeLine({ a: 1 }));
    const out = [...d.push(bytes.slice(0, 11)), ...d.push(bytes.slice(11)), ...d.end()];
    assert.deepEqual(out.map((o) => (o.ok ? o.value : null)), [{ note: '咖啡' }, { a: 1 }]);
  });

  it('壞行回報行號，不中斷後續', () => {
    const d = new NdjsonDecoder();
    const out = [...d.push('{"a":1}\n{bad\r\n\n{"b":2}'), ...d.end()];
    assert.equal(out.length, 3);
    assert.equal(out[1]!.ok, false);
    assert.equal(out[1]!.line, 2);
    assert.equal(out[2]!.ok && out[2]!.line, 4);
  });
});

describe('SequenceTracker', () => {
  it('重送相同內容視為 duplicate，不重複保存', () => {
    const t = new SequenceTracker();
    assert.equal(t.accept(sample(0)), 'new');
    assert.equal(t.accept(sample(0)), 'duplicate');
    assert.equal(t.ordered('s1', 'b1').length, 1);
  });

  it('同序號不同內容為 conflict，保留先收到的原始資料', () => {
    const t = new SequenceTracker();
    t.accept(sample(0));
    assert.equal(t.accept(sample(0, { bt: 101 })), 'conflict');
    assert.equal((t.ordered('s1', 'b1')[0] as SampleMessage).bt, 100);
  });

  it('偵測缺口並在補傳後消除', () => {
    const t = new SequenceTracker();
    for (const s of [0, 1, 4, 5]) t.accept(sample(s));
    assert.deepEqual(t.gaps('s1', 'b1'), [[2, 3]]);
    assert.equal(t.contiguousUntil('s1', 'b1'), 1);
    assert.equal(t.accept(sample(2)), 'late');
    assert.equal(t.accept(sample(3)), 'late');
    assert.deepEqual(t.gaps('s1', 'b1'), []);
    assert.equal(t.contiguousUntil('s1', 'b1'), 5);
  });

  it('不同 boot_id 為獨立序號空間', () => {
    const t = new SequenceTracker();
    t.accept(sample(0));
    assert.equal(t.accept(sample(0, { boot_id: 'b2' })), 'new');
  });
});

describe('CommandLedger', () => {
  const cmd: CommandMessage = { v: 1, type: 'command', request_id: 'r1', session_id: 's1', action: 'event', params: { event: 'CHARGE' } };

  it('同 request_id 重送不重複執行', () => {
    const ledger = new CommandLedger();
    let executed = 0;
    const exec = () => ({ ok: true, seq: 10 + executed++ });
    const a = ledger.handle(cmd, exec);
    const b = ledger.handle({ ...cmd }, exec);
    assert.equal(executed, 1);
    assert.equal(b.replayed, true);
    assert.deepEqual(a.ack, b.ack);
  });

  it('同 request_id 不同內容被拒絕', () => {
    const ledger = new CommandLedger();
    ledger.handle(cmd, () => ({ ok: true, seq: 1 }));
    const r = ledger.handle({ ...cmd, params: { event: 'DROP' } }, () => ({ ok: true, seq: 2 }));
    assert.equal(r.ack.ok, false);
  });
});
