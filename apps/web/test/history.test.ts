import { describe, expect, it } from 'vitest';
import type { Event, EventName, Hello, Message, Sample } from '@roastlab/protocol';
import { DemoOperator, VirtualDevice } from '@roastlab/simulator';
import { canManualSave, captureRecord, defaultTitle, recordIdFor, saveSession, sessionKey, shouldAutoSave, type CaptureSource } from '../src/history/capture';
import { alignByCharge, buildOverlay, compareColumn, MAX_COMPARE, toggleSelection } from '../src/history/compare';
import { CSV_COLUMNS, exportFileName, parseRecordJson, recordToCsv, recordToJson } from '../src/history/exchange';
import { createMemoryStore, RECORD_SCHEMA_VERSION, summarize, type RoastRecord, type RoastStore } from '../src/history/types';

const BOOT = 'boot-1';
const SESSION = 'sess-1';

const sample = (seq: number, ms: number, bt: number | null, et: number | null = null, xt: number | null = null, faults?: Sample['faults']): Sample => ({
  v: 1,
  type: 'sample',
  boot_id: BOOT,
  session_id: SESSION,
  seq,
  elapsed_ms: ms,
  bt,
  et,
  xt,
  ...(faults ? { faults } : {}),
});

const event = (seq: number, ms: number, name: EventName, value: number | null = null): Event => ({
  v: 1,
  type: 'event',
  boot_id: BOOT,
  session_id: SESSION,
  seq,
  elapsed_ms: ms,
  event: name,
  value,
  source: 'manual',
  request_id: null,
});

const hello = (simulated: boolean): Hello => ({
  v: 1,
  type: 'hello',
  boot_id: BOOT,
  device: { model: 'X10', firmware: '0.1.0', simulated },
  protocol_versions: [1],
  channels: ['bt', 'et', 'xt'],
  transports: ['wifi'],
  sample_interval_ms: 500,
});

function source(over: Partial<CaptureSource> = {}): CaptureSource {
  return {
    hello: hello(false),
    bootId: BOOT,
    sessionId: SESSION,
    samples: [sample(0, 0, 150, 200, null), sample(1, 1000, null, 201, 90, { bt: 'open' }), sample(3, 2000, 148, null, 91)],
    events: [event(2, 1500, 'CHARGE')],
    ...over,
  };
}

/** 依里程碑時間（ms）造一筆紀錄；每秒一筆樣本，BT 線性上升。 */
function makeRecord(id: string, milestones: Partial<Record<EventName, number>>, opts: { simulated?: boolean; endMs?: number; createdAt?: string } = {}): RoastRecord {
  const end = opts.endMs ?? 700_000;
  let seq = 0;
  const samples: Sample[] = [];
  for (let ms = 0; ms <= end; ms += 1000) samples.push(sample(seq++, ms, 100 + ms / 5000, 200, null));
  const events = Object.entries(milestones).map(([name, ms]) => event(seq++, ms!, name as EventName));
  return {
    schema: RECORD_SCHEMA_VERSION,
    id,
    createdAt: opts.createdAt ?? '2026-12-01T08:00:00.000Z',
    title: `紀錄 ${id}`,
    notes: '',
    simulated: opts.simulated ?? false,
    source: { bootId: BOOT, sessionId: SESSION, model: 'X10', firmware: '0.1.0' },
    samples,
    events,
  };
}

describe('captureRecord', () => {
  const now = new Date('2026-12-06T06:30:00.000Z');

  it('沒有批次或沒有樣本時不建立紀錄', () => {
    expect(captureRecord(source({ sessionId: null }), { id: 'x', now })).toBeNull();
    expect(captureRecord(source({ samples: [] }), { id: 'x', now })).toBeNull();
  });

  it('原樣保留樣本與事件，缺值維持 null、不轉 0', () => {
    const r = captureRecord(source(), { id: 'r1', now })!;
    expect(r.schema).toBe(RECORD_SCHEMA_VERSION);
    expect(r.createdAt).toBe(now.toISOString());
    expect(r.samples).toEqual(source().samples);
    expect(r.samples[1]!.bt).toBeNull();
    expect(r.samples[1]!.faults).toEqual({ bt: 'open' });
    expect(r.samples[0]!.xt).toBeNull();
    expect(r.events).toEqual(source().events);
    expect(r.source).toEqual({ bootId: BOOT, sessionId: SESSION, model: 'X10', firmware: '0.1.0' });
    expect(r.notes).toBe('');
    expect(r.title).toBe(defaultTitle(now));
  });

  it('深拷貝：之後連線資料變動不影響已建立的紀錄', () => {
    const src = source();
    const r = captureRecord(src, { id: 'r1', now })!;
    (src.samples as Sample[])[0]!.bt = 999;
    (src.samples as Sample[]).push(sample(9, 9000, 1));
    expect(r.samples[0]!.bt).toBe(150);
    expect(r.samples).toHaveLength(3);
  });

  it('simulated 取自 hello.device.simulated；未收到 hello 時保守視為模擬，型號韌體為 null', () => {
    expect(captureRecord(source({ hello: hello(true) }), { id: 'a', now })!.simulated).toBe(true);
    expect(captureRecord(source({ hello: hello(false) }), { id: 'a', now })!.simulated).toBe(false);
    const r = captureRecord(source({ hello: null }), { id: 'a', now })!;
    expect(r.simulated).toBe(true);
    expect(r.source.model).toBeNull();
    expect(r.source.firmware).toBeNull();
  });

  it('批次識別與 ID', () => {
    expect(sessionKey(source())).toBe(`${BOOT}/${SESSION}`);
    expect(sessionKey(source({ bootId: null }))).toBeNull();
    expect(recordIdFor(source())).toBe(`r-${BOOT}-${SESSION}`);
  });

  it('以虛擬裝置完整跑一批：DONE 時可擷取、標示模擬、事件齊全', () => {
    const device = new VirtualDevice({ seed: 7 });
    const op = new DemoOperator(device);
    const src: CaptureSource & { samples: Sample[]; events: Event[] } = { hello: device.hello(), bootId: null, sessionId: null, samples: [], events: [] };
    const take = (ms: readonly Message[]) => {
      for (const m of ms) {
        if (m.type !== 'sample' && m.type !== 'event') continue;
        src.bootId = m.boot_id;
        src.sessionId = m.session_id;
        if (m.type === 'sample') src.samples.push(m);
        else src.events.push(m);
      }
    };
    take(op.observe([]));
    for (let i = 0; i < 20_000 && device.state !== 'DONE'; i++) {
      const live = device.advance(500);
      take(live);
      take(op.observe(live));
    }
    expect(device.state).toBe('DONE');
    const r = captureRecord(src, { id: 'sim', now })!;
    expect(r.simulated).toBe(true);
    const names = r.events.map((e) => e.event);
    for (const n of ['CHARGE', 'FC_START', 'DROP', 'COOL_END'] as const) expect(names).toContain(n);
    expect(summarize(r).roastMs).toBeGreaterThan(0);
    // 匯出 JSON 再匯入（含 Zod 驗證）可還原
    const back = parseRecordJson(recordToJson(r), new Set(), () => 'n');
    expect(back.ok && back.record).toEqual(r);
  });
});

describe('自動／手動存檔條件', () => {
  const base = { state: 'DONE' as const, key: 'b/s', sampleCount: 10, gapCount: 0, saved: new Set<string>() };

  it('DONE、有資料、無缺口、未存過時才自動存', () => {
    expect(shouldAutoSave(base)).toBe(true);
    expect(shouldAutoSave({ ...base, state: 'COOLING' })).toBe(false);
    expect(shouldAutoSave({ ...base, gapCount: 1 })).toBe(false);
    expect(shouldAutoSave({ ...base, sampleCount: 0 })).toBe(false);
    expect(shouldAutoSave({ ...base, key: null })).toBe(false);
    expect(shouldAutoSave({ ...base, saved: new Set(['b/s']) })).toBe(false);
  });

  it('手動存：烘焙中且連線時不開放；斷線或冷卻後可存；存過不可再存', () => {
    const m = { state: 'ROASTING' as const, key: 'b/s', sampleCount: 10, saved: new Set<string>(), linkOpen: true };
    expect(canManualSave(m)).toBe(false);
    expect(canManualSave({ ...m, state: 'PREHEAT' })).toBe(false);
    expect(canManualSave({ ...m, linkOpen: false })).toBe(true);
    expect(canManualSave({ ...m, state: 'COOLING' })).toBe(true);
    expect(canManualSave({ ...m, state: 'DONE' })).toBe(true);
    expect(canManualSave({ ...m, state: 'DONE', saved: new Set(['b/s']) })).toBe(false);
    expect(canManualSave({ ...m, state: 'DONE', sampleCount: 0 })).toBe(false);
  });
});

describe('saveSession', () => {
  it('同一批次只存一次', async () => {
    const store = createMemoryStore();
    const first = await saveSession(store, source(), new Date());
    expect(first).toMatchObject({ ok: true, alreadySaved: false });
    const second = await saveSession(store, source(), new Date());
    expect(second).toMatchObject({ ok: true, alreadySaved: true });
    expect(await store.list()).toHaveLength(1);
  });

  it('ID 碰撞但來源不同時改用新 ID，不覆寫既有紀錄', async () => {
    const other = makeRecord(recordIdFor(source())!, { CHARGE: 0 });
    other.source.sessionId = 'other';
    const store = createMemoryStore([other]);
    const r = await saveSession(store, source(), new Date(), () => 'r-new');
    expect(r).toMatchObject({ ok: true, alreadySaved: false });
    expect((await store.list()).map((s) => s.id).sort()).toEqual(['r-boot-1-sess-1', 'r-new']);
    expect((await store.get(other.id))!.source.sessionId).toBe('other');
  });

  it('沒有資料時回報錯誤', async () => {
    expect(await saveSession(createMemoryStore(), source({ samples: [] }), new Date())).toMatchObject({ ok: false });
    expect(await saveSession(createMemoryStore(), source({ sessionId: null }), new Date())).toMatchObject({ ok: false });
  });
});

describe('CSV 匯出', () => {
  it('欄位、排序、空白缺值、故障與事件欄', () => {
    const r = captureRecord(source({ events: [event(2, 1500, 'CHARGE'), event(4, 2000, 'POWER', 60)] }), { id: 'c', now: new Date() })!;
    const lines = recordToCsv(r).trimEnd().split('\r\n');
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    expect(lines.slice(1)).toEqual([
      '0,150,200,,,,,,false',
      '1000,,201,90,bt:open,,,,false',
      '1500,,,,,CHARGE,,manual,false',
      '2000,148,,91,,,,,false',
      '2000,,,,,POWER,60,manual,false',
    ]);
    expect(recordToCsv(r)).not.toMatch(/,0,/);
  });

  it('模擬紀錄每列標示 simulated=true，檔名加註', () => {
    const r = makeRecord('s', { CHARGE: 0 }, { simulated: true, endMs: 2000 });
    r.title = 'Yirga 耶加 / light: "測試"';
    expect(recordToCsv(r).trimEnd().split('\r\n').slice(1).every((l) => l.endsWith(',true'))).toBe(true);
    expect(exportFileName(r, 'csv')).toBe('roastlab-2026-12-01-0800-Yirga_light-SIMULATED.csv');
    expect(exportFileName({ ...r, simulated: false, title: '淺焙' }, 'json')).toBe('roastlab-2026-12-01-0800.json');
  });
});

describe('JSON 匯入驗證', () => {
  const rec = () => makeRecord('imp', { CHARGE: 60_000, FC_START: 480_000, DROP: 600_000 }, { endMs: 5_000 });

  it('往返一致', () => {
    const r = rec();
    const out = parseRecordJson(recordToJson(r), new Set(), () => 'new');
    expect(out).toEqual({ ok: true, record: r, renamed: false });
  });

  it('id 衝突時產生新 id（略過仍衝突者）', () => {
    const ids = ['imp', 'r-1'];
    let n = 0;
    const out = parseRecordJson(recordToJson(rec()), new Set(ids), () => `r-${++n}`);
    expect(out.ok && out.record.id).toBe('r-2');
    expect(out.ok && out.renamed).toBe(true);
  });

  it('缺值 null 維持 null', () => {
    const r = rec();
    r.samples[0] = { ...r.samples[0]!, bt: null, faults: { bt: 'open' } };
    const out = parseRecordJson(recordToJson(r), new Set(), () => 'x');
    expect(out.ok && out.record.samples[0]!.bt).toBeNull();
  });

  const bad = (mutate: (r: Record<string, unknown>) => void, pattern: RegExp) => {
    const r = JSON.parse(recordToJson(rec())) as Record<string, unknown>;
    mutate(r);
    const out = parseRecordJson(JSON.stringify(r), new Set(), () => 'x');
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(pattern);
  };

  it('拒絕各種不合格式的資料', () => {
    expect(parseRecordJson('{oops', new Set(), () => 'x')).toMatchObject({ ok: false });
    expect(parseRecordJson('[]', new Set(), () => 'x')).toMatchObject({ ok: false });
    bad((r) => (r.schema = 2), /格式版本/);
    bad((r) => delete r.id, /id/);
    bad((r) => (r.createdAt = 'yesterday'), /createdAt/);
    bad((r) => (r.simulated = 'no'), /simulated/);
    bad((r) => (r.source = { bootId: 1 }), /source/);
    bad((r) => (r.samples = []), /沒有任何樣本/);
    bad((r) => ((r.samples as Sample[])[0]!.bt = 5000), /samples\[0\]/);
    bad((r) => ((r.samples as Sample[])[1]!.faults = { et: 'open' }), /samples\[1\]/);
    bad((r) => (((r.events as Event[])[0] as { event: string }).event = 'BOOM'), /events\[0\]/);
    bad((r) => ((r.samples as Sample[])[2]!.session_id = 'other'), /同一批次/);
    bad((r) => ((r.source as { bootId: string }).bootId = 'zzz'), /source/);
    bad((r) => ((r.samples as Sample[])[2]!.seq = 0), /序號 0 重複/);
  });
});

describe('比較：對齊與對照表', () => {
  it('以 CHARGE 為 0 對齊，入豆前為負；缺 CHARGE 時無法對齊', () => {
    const a = alignByCharge(makeRecord('a', { CHARGE: 30_000 }, { endMs: 60_000 }));
    expect(a.chargeMs).toBe(30_000);
    expect(a.tMs[0]).toBe(-30_000);
    expect(a.tMs.at(-1)).toBe(30_000);
    expect(a.bt).toHaveLength(a.tMs.length);
    const none = alignByCharge(makeRecord('n', {}, { endMs: 5000 }));
    expect(none.chargeMs).toBeNull();
    expect(none.tMs).toEqual([]);
  });

  it('聯集時間軸，不內插：沒有樣本的位置為 null', () => {
    const r1 = makeRecord('1', { CHARGE: 0 }, { endMs: 2000 });
    const r2 = makeRecord('2', { CHARGE: 500 }, { endMs: 1500 });
    r1.samples[1] = { ...r1.samples[1]!, bt: null, faults: { bt: 'open' } };
    const o = buildOverlay([alignByCharge(r1), alignByCharge(r2), alignByCharge(makeRecord('n', {}, { endMs: 1000 }))]);
    expect(o.x).toEqual([-0.5, 0, 0.5, 1, 2]);
    expect(o.series).toHaveLength(2); // 無 CHARGE 者排除
    expect(o.series[0]!.bt).toEqual([null, 100, null, null, 100.4]); // 1 秒處斷偶 → null
    expect(o.series[1]!.bt).toEqual([100, null, 100.2, null, null]);
  });

  it('對照表：里程碑相對入豆、各階段與 DTR；缺事件為 null', () => {
    const c = compareColumn(makeRecord('a', { CHARGE: 60_000, DRY_END: 300_000, FC_START: 540_000, DROP: 660_000 }));
    expect(c.times.DRY_END).toBe(240_000);
    expect(c.times.FC_START).toBe(480_000);
    expect(c.times.DROP).toBe(600_000);
    expect(c.times.TP).toBeNull();
    expect(c.dryingMs).toBe(240_000);
    expect(c.maillardMs).toBe(240_000);
    expect(c.developmentMs).toBe(120_000);
    expect(c.totalMs).toBe(600_000);
    expect(c.dtrPct).toBeCloseTo(20);
    expect(c.bt.FC_START).toBeCloseTo(100 + 540_000 / 5000);

    const partial = compareColumn(makeRecord('b', { CHARGE: 0, FC_START: 400_000 }));
    expect(partial.totalMs).toBeNull();
    expect(partial.dtrPct).toBeNull();
    expect(partial.maillardMs).toBeNull();
    const noCharge = compareColumn(makeRecord('c', { FC_START: 400_000, DROP: 500_000 }));
    expect(noCharge.times.FC_START).toBeNull();
    expect(noCharge.dtrPct).toBeNull();
  });

  it(`勾選最多 ${MAX_COMPARE} 筆`, () => {
    let s: string[] = [];
    for (const id of ['a', 'b', 'c', 'd']) s = toggleSelection(s, id);
    expect(s).toEqual(['a', 'b', 'c']);
    s = toggleSelection(s, 'b');
    expect(s).toEqual(['a', 'c']);
  });
});

/** RoastStore 行為規格；IndexedDB 實作若環境有 indexedDB 也跑同一套。 */
function storeContract(name: string, make: () => RoastStore | Promise<RoastStore>) {
  describe(`RoastStore 規格：${name}`, () => {
    it('新增、依時間由新到舊列出、取回', async () => {
      const store = await make();
      await store.add(makeRecord('old', { CHARGE: 0, DROP: 600_000 }, { createdAt: '2026-01-01T00:00:00.000Z', endMs: 3000 }));
      await store.add(makeRecord('new', { CHARGE: 0 }, { createdAt: '2026-02-01T00:00:00.000Z', endMs: 3000, simulated: true }));
      const list = await store.list();
      expect(list.map((r) => r.id)).toEqual(['new', 'old']);
      expect(list[1]!.roastMs).toBe(600_000);
      expect(list[0]!.roastMs).toBeNull();
      expect(list[0]!.simulated).toBe(true);
      expect((await store.get('old'))!.samples).toHaveLength(4);
      expect(await store.get('none')).toBeNull();
    });

    it('重複 id 拒絕，原資料不變', async () => {
      const store = await make();
      const r = makeRecord('dup', { CHARGE: 0 }, { endMs: 2000 });
      await store.add(r);
      const evil = { ...r, samples: [] };
      await expect(store.add(evil)).rejects.toThrow(/已存在/);
      expect((await store.get('dup'))!.samples).toEqual(r.samples);
    });

    it('updateMeta 只改標題與備註，原始 samples／events 不可被改動', async () => {
      const store = await make();
      const r = makeRecord('m', { CHARGE: 0 }, { endMs: 2000 });
      await store.add(r);
      await store.updateMeta('m', { title: '新標題', notes: '甜感佳', samples: [], events: [], simulated: false } as never);
      const got = (await store.get('m'))!;
      expect(got.title).toBe('新標題');
      expect(got.notes).toBe('甜感佳');
      expect(got.samples).toEqual(r.samples);
      expect(got.events).toEqual(r.events);
      expect((await store.list())[0]!.title).toBe('新標題');
      await expect(store.updateMeta('none', { title: 'x' })).rejects.toThrow();
    });

    it('get 回傳複本，修改不影響儲存內容；刪除', async () => {
      const store = await make();
      await store.add(makeRecord('c', { CHARGE: 0 }, { endMs: 2000 }));
      const got = (await store.get('c'))!;
      got.samples[0]!.bt = 999;
      expect((await store.get('c'))!.samples[0]!.bt).toBe(100);
      await store.remove('c');
      expect(await store.get('c')).toBeNull();
      expect(await store.list()).toEqual([]);
    });
  });
}

storeContract('記憶體', () => createMemoryStore());

if (typeof indexedDB !== 'undefined') {
  let n = 0;
  storeContract('IndexedDB', async () => {
    const { createIdbStore } = await import('../src/history/idbStore');
    return createIdbStore(indexedDB, `roastlab-test-${++n}`);
  });
}
