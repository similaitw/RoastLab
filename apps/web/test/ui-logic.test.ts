import { describe, expect, it } from 'vitest';
import type { Event } from '@roastlab/protocol';
import { lastSettings, nextSuggested, phaseProgress } from '../src/derive';
import { DEFAULT_PREFS, loadPrefs, parsePrefs, savePrefs, seriesVisibility, PREFS_KEY } from '../src/prefs';

describe('prefs', () => {
  it('無資料或壞資料回到預設', () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('{bad')).toEqual(DEFAULT_PREFS);
  });

  it('逐欄驗證：保留合法欄位，非法欄位回預設', () => {
    const p = parsePrefs(JSON.stringify({ channels: { et: false, xt: 'no' }, rorWindowS: 3, theme: 'dark' }));
    expect(p.channels).toEqual({ et: false, xt: true });
    expect(p.rorWindowS).toBe(15);
    expect(p.theme).toBe('dark');
  });

  it('存取來回一致；storage 丟例外時不影響使用', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const p = { ...DEFAULT_PREFS, channels: { et: true, xt: false } };
    savePrefs(storage, p);
    expect(mem.has(PREFS_KEY)).toBe(true);
    expect(loadPrefs(storage)).toEqual(p);
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(loadPrefs(broken)).toEqual(DEFAULT_PREFS);
    expect(() => savePrefs(broken, p)).not.toThrow();
  });

  it('ET 關閉時 ET RoR 也不顯示', () => {
    const v = seriesVisibility({ ...DEFAULT_PREFS, channels: { et: false, xt: true }, ror: { bt: true, et: true } });
    expect(v).toEqual({ bt: true, et: false, xt: true, btRor: true, etRor: false });
  });
});

describe('phaseProgress', () => {
  it('未入豆時無階段', () => {
    expect(phaseProgress({}, 5000)).toEqual({ segments: [], totalMs: null, liveDtrPct: null });
  });

  it('乾燥中只有乾燥一段，且為進行中', () => {
    const p = phaseProgress({ CHARGE: 60_000 }, 180_000);
    expect(p.segments).toEqual([{ key: 'drying', label: '乾燥', ms: 120_000, active: true }]);
    expect(p.liveDtrPct).toBeNull();
  });

  it('發展中以目前時間計算 DTR；下豆後凍結', () => {
    const m = { CHARGE: 0, DRY_END: 240_000, FC_START: 480_000 };
    const live = phaseProgress(m, 600_000);
    expect(live.segments.map((s) => s.ms)).toEqual([240_000, 240_000, 120_000]);
    expect(live.liveDtrPct).toBeCloseTo(20);
    const dropped = phaseProgress({ ...m, DROP: 600_000 }, 900_000);
    expect(dropped.totalMs).toBe(600_000);
    expect(dropped.segments.every((s) => !s.active)).toBe(true);
  });

  it('漏標轉黃時不捏造梅納階段', () => {
    const p = phaseProgress({ CHARGE: 0, FC_START: 480_000 }, 540_000);
    expect(p.segments.map((s) => s.key)).toEqual(['drying', 'development']);
    expect(p.segments[0]!.ms).toBe(480_000);
  });
});

describe('nextSuggested', () => {
  it('依狀態與已標記事件建議', () => {
    expect(nextSuggested('IDLE', {})).toBeNull();
    expect(nextSuggested('PREHEAT', {})).toBe('CHARGE');
    expect(nextSuggested('ROASTING', { CHARGE: 0 })).toBe('TP');
    expect(nextSuggested('ROASTING', { CHARGE: 0, TP: 1 })).toBe('DRY_END');
    expect(nextSuggested('ROASTING', { CHARGE: 0, FC_START: 5 })).toBe('FC_END');
    expect(nextSuggested('COOLING', {})).toBe('COOL_END');
  });
});

describe('lastSettings', () => {
  it('取每種設定最後一次數值，忽略里程碑', () => {
    const ev = (event: Event['event'], value: number | null, seq: number): Event => ({
      v: 1, type: 'event', boot_id: 'b', session_id: 's', seq, elapsed_ms: seq * 1000, event, value, source: 'manual', request_id: null,
    });
    expect(lastSettings([ev('CHARGE', null, 1), ev('POWER', 85, 2), ev('POWER', 70, 3), ev('AIRFLOW', 3, 4)])).toEqual({ POWER: 70, AIRFLOW: 3 });
  });
});
