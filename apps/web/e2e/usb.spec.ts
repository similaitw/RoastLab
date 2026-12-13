import { expect, TEMP, test, ui } from './support';

/**
 * USB Web Serial 單探針流程：以瀏覽器內的假 navigator.serial 模擬 V0.4 韌體回應。
 * 這是自動化測試，不是真實 USB 驗證；實機驗收見 HANDOFF.md。
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const state = {
      bt: 25 as number | null,
      at: 28.19,
      silent: false,
      writes: [] as string[],
      ctrl: null as ReadableStreamDefaultController<Uint8Array> | null,
      unplug() {
        state.ctrl?.error(new Error('The device has been lost.'));
      },
    };
    const emit = (text: string) => {
      // 故意切成碎片，涵蓋半行處理
      for (let i = 0; i < text.length; i += 4) state.ctrl?.enqueue(enc.encode(text.slice(i, i + 4)));
    };
    const fmt = (v: number | null) => (v === null ? '-1.00' : v.toFixed(2));
    const port = {
      readable: null as ReadableStream<Uint8Array> | null,
      writable: null as WritableStream<Uint8Array> | null,
      async open() {
        let pending = '';
        port.readable = new ReadableStream<Uint8Array>({
          start: (c) => {
            state.ctrl = c;
          },
        });
        port.writable = new WritableStream<Uint8Array>({
          write: (chunk) => {
            pending += dec.decode(chunk);
            let nl: number;
            while ((nl = pending.indexOf('\n')) !== -1) {
              const cmd = pending.slice(0, nl).trim();
              pending = pending.slice(nl + 1);
              state.writes.push(cmd);
              if (state.silent) continue;
              if (cmd === 'READ') emit(`${fmt(state.at)},-1.00,${fmt(state.bt)}\r\n`);
              else if (cmd === 'STOP') emit('# DEBUG OFF\r\n');
              else if (cmd === 'UNITS,C') emit('# OK\r\n');
              else if (cmd === 'VER') emit('# RoastLab ESP32 V0.4\r\n');
            }
          },
        });
        emit('rst:0x1 (POWERON_RESET)\r\n');
      },
      async close() {
        try {
          state.ctrl?.close();
        } catch {
          // already errored/closed
        }
      },
    };
    Object.defineProperty(navigator, 'serial', { value: { requestPort: async () => port }, configurable: true });
    (window as unknown as { __mockSerial: typeof state }).__mockSerial = state;
  });
});

type Mock = { bt: number | null; silent: boolean; writes: string[]; unplug(): void };
const setMock = (page: import('@playwright/test').Page, patch: Partial<Pick<Mock, 'bt' | 'silent'>>) =>
  page.evaluate((p) => Object.assign((window as unknown as { __mockSerial: Mock }).__mockSerial, p), patch);

test('USB 單探針：握手確認 V0.4 與 °C、即時 BT、事件、逾時缺口、拔線', async ({ page }) => {
  const u = ui(page);
  await page.goto('/?serial');
  const bar = page.getByRole('region', { name: 'ESP32 Web Serial 連線' });
  await expect(u.simBadge).toHaveCount(0);

  await bar.getByTestId('serial-connect-btn').click();
  await expect(bar.getByTestId('serial-fw')).toHaveText('韌體 V0.4 · °C 已確認', { timeout: 10_000 });
  await expect(bar).toContainText('25.00 °C');
  const writes = await page.evaluate(() => (window as unknown as { __mockSerial: Mock }).__mockSerial.writes.slice(0, 4));
  expect(writes).toEqual(['STOP', 'UNITS,C', 'VER', 'READ']);

  // 單探針：不顯示 ET / XT 讀值
  await expect(page.getByTestId('readout-et')).toHaveCount(0);
  await expect(page.getByTestId('readout-xt')).toHaveCount(0);

  await u.startButton.click();
  await expect(u.state).toHaveText('預熱監測');
  await setMock(page, { bt: 180 });
  await expect(u.readout('bt')).toHaveText(TEMP);
  await u.eventButton('入豆').click();
  await expect(u.state).toHaveText('烘焙中');
  await expect(u.eventItems).toHaveText([/入豆$/]);

  // 裝置停止回應：出現提醒，BT 不沿用舊值
  await setMock(page, { silent: true });
  await expect(bar.getByTestId('serial-warn')).toContainText('無回應', { timeout: 15_000 });
  const gaps = await page.evaluate(() => {
    const c = (window as unknown as { __roastlab: { client: import('../src/client').DeviceClient } }).__roastlab.client;
    return c.samples.filter((s) => s.bt === null && s.faults?.bt === 'no_response').length;
  });
  expect(gaps).toBeGreaterThan(0);

  // 恢復後提醒消失
  await setMock(page, { silent: false });
  await expect(bar.getByTestId('serial-warn')).toHaveCount(0, { timeout: 10_000 });

  // 拔線：回到可重新連線的狀態
  await page.evaluate(() => (window as unknown as { __mockSerial: Mock }).__mockSerial.unplug());
  await expect(bar.getByTestId('serial-connect-btn')).toBeVisible({ timeout: 10_000 });
  await expect(bar).toContainText('lost');
});
