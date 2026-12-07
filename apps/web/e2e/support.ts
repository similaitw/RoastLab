import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test as base, type Locator, type Page } from '@playwright/test';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

export interface SimulatorProcess {
  port: number;
  url: string;
  stop(): Promise<void>;
}

/**
 * 啟動獨立模擬器（--ws 0 由系統指派埠號），每個測試一台，彼此狀態不互相影響。
 * 以 stderr 的啟動訊息判斷就緒，不靠固定等待。
 */
export async function startSimulator(args: string[]): Promise<SimulatorProcess> {
  const child: ChildProcess = spawn(`${ROOT}/node_modules/.bin/tsx`, ['simulator/src/cli.ts', '--ws', '0', ...args], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let log = '';
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`模擬器啟動逾時：${log}`)), 20_000);
    child.stderr!.on('data', (chunk: Buffer) => {
      log += chunk.toString();
      const m = /ws:\/\/localhost:(\d+)/.exec(log);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`模擬器提前結束（${code}）：${log}`));
    });
  });
  return {
    port,
    url: `ws://127.0.0.1:${port}`,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) return resolve();
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
      }),
  };
}

/** 每個測試自帶一台模擬器；用 `test.use({ simArgs: [...] })` 指定參數。 */
export const test = base.extend<{ simArgs: string[]; sim: SimulatorProcess }>({
  simArgs: [['--manual'], { option: true }],
  sim: async ({ simArgs }, use) => {
    const sim = await startSimulator(simArgs);
    await use(sim);
    await sim.stop();
  },
});

export { expect };

/** 介面上的常用區塊。選擇器優先用 role / label，狀態與讀值用 data-testid。 */
export function ui(page: Page) {
  const actions = page.getByRole('region', { name: '操作' });
  const eventLog = page.locator('section.panel', { has: page.getByRole('heading', { name: '事件紀錄', exact: true }) });
  const deviceMetric = (term: string): Locator => page.locator('section.panel dl.metrics dt', { hasText: term }).locator('+ dd');
  return {
    state: page.getByTestId('roast-state'),
    link: page.getByTestId('link-state'),
    readout: (ch: 'bt' | 'et' | 'xt') => page.getByTestId(`readout-${ch}`).locator('.readout-value'),
    simBadge: page.getByText('模擬資料・非實測'),
    actions,
    /** 操作區的事件按鈕；名稱以事件中文開頭（後面接時間或快捷鍵）。 */
    eventButton: (label: string) => actions.getByRole('button', { name: new RegExp(`^${label}(?!結束)`) }),
    startButton: actions.getByRole('button', { name: '開始監測' }),
    resetButton: actions.getByRole('button', { name: '結束本批次' }),
    eventItems: eventLog.getByRole('listitem'),
    toast: page.getByRole('status'),
    received: deviceMetric('已收訊息'),
    duplicates: deviceMetric('重複丟棄'),
    gaps: deviceMetric('補傳中缺口'),
    lost: deviceMetric('確認遺失'),
  };
}

/** 溫度讀值格式（例如 `183.4°C`）；缺值顯示 `--`，故障顯示中文標籤。 */
export const TEMP = /^\d+\.\d°C$/;

export interface ClientSnapshot {
  link: string;
  sessionId: string | null;
  sampleSeqs: number[];
  eventSeqs: number[];
  eventNames: string[];
  received: number;
  duplicates: number;
  afterSeq: number | null;
  lastSeen: number | null;
  gaps: [number, number][];
  lost: [number, number][];
}

/** 讀取網頁內 DeviceClient 的本地副本（僅開發模式掛在 window.__roastlab）。 */
export function snapshot(page: Page): Promise<ClientSnapshot> {
  return page.evaluate(() => {
    const conn = (window as unknown as { __roastlab?: { client: import('../src/client').DeviceClient } }).__roastlab;
    if (!conn) throw new Error('window.__roastlab 不存在（需以 Vite 開發模式執行）');
    const c = conn.client;
    const t = c.tracker;
    return {
      link: c.link,
      sessionId: c.sessionId,
      sampleSeqs: c.samples.map((s) => s.seq),
      eventSeqs: c.events.map((e) => e.seq),
      eventNames: c.events.map((e) => e.event),
      received: c.received,
      duplicates: c.duplicates,
      afterSeq: t?.afterSeq ?? null,
      lastSeen: t?.lastSeen ?? null,
      gaps: t?.gaps() ?? [],
      lost: t?.lostRanges() ?? [],
    };
  });
}

/** 樣本與事件共用同一序號空間：合併後應為 0..N 連續、無重複。 */
export function expectContiguousUnique(s: ClientSnapshot): void {
  expect(new Set(s.sampleSeqs).size, '樣本序號不可重複').toBe(s.sampleSeqs.length);
  expect(new Set(s.eventSeqs).size, '事件序號不可重複').toBe(s.eventSeqs.length);
  const all = [...s.sampleSeqs, ...s.eventSeqs].sort((a, b) => a - b);
  expect(all, '序號需從 0 起連續').toEqual(all.map((_, i) => i));
}
