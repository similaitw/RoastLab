import { describe, expect, it } from 'vitest';
import { PRESET_FAULTS, parseFaultSpec } from '../src/faults';
import { VirtualDevice } from '../src';

describe('parseFaultSpec', () => {
  it('只給名稱時使用預設區間', () => {
    expect(parseFaultSpec('xt-open')).toEqual(PRESET_FAULTS['xt-open']);
  });

  it('名稱@起-迄 以秒覆寫區間，保留故障種類', () => {
    expect(parseFaultSpec('xt-open@10-30')).toEqual({ kind: 'sensor', channel: 'xt', fault: 'open', from_ms: 10_000, to_ms: 30_000 });
    expect(parseFaultSpec('dup@0.5-2')).toEqual({ kind: 'duplicate', from_ms: 500, to_ms: 2_000 });
  });

  it('不修改預設值物件', () => {
    parseFaultSpec('drop@1-2');
    expect(PRESET_FAULTS.drop).toEqual({ kind: 'transport_drop', from_ms: 120_000, to_ms: 150_000 });
  });

  it.each(['nope', 'nope@1-2', 'xt-open@', 'xt-open@abc', 'xt-open@5', 'xt-open@-1-3', 'xt-open@30-10', 'xt-open@5-5'])('拒絕無效參數 %s', (spec) => {
    expect(() => parseFaultSpec(spec)).toThrow();
  });

  it('自訂區間的感測器故障在區間內輸出 null 與故障旗標，區間外恢復', () => {
    const d = new VirtualDevice({ faults: [parseFaultSpec('xt-open@1-2')] });
    d.receive({ v: 1, type: 'command', request_id: 'r1', session_id: null, action: 'start_monitor', params: {} });
    const out = d.advance(3_000).filter((m) => m.type === 'sample');
    for (const s of out) {
      if (s.type !== 'sample') continue;
      const inWindow = s.elapsed_ms >= 1_000 && s.elapsed_ms < 2_000;
      expect(s.xt === null).toBe(inWindow);
      expect(s.faults?.xt).toBe(inWindow ? 'open' : undefined);
      expect(s.bt).not.toBeNull();
    }
  });
});
