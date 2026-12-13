import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { devices, type Page } from '@playwright/test';
import { expect, test, ui } from './support';
import { installSerialMock } from './serialMock';

/**
 * 手機版面：以 Pixel 7 直式（412×839）與橫式（863×360）視窗跑展示模式與假 USB，
 * 檢查烘焙中最常按的按鈕不用捲動就按得到，並輸出截圖供人工檢查（模擬資料，非實測）。
 */
const SHOTS = fileURLToPath(new URL('../test-results/mobile-shots/', import.meta.url));
mkdirSync(SHOTS, { recursive: true });

const pick = ({ viewport, deviceScaleFactor, isMobile, hasTouch, userAgent }: (typeof devices)[string]) => ({
  viewport,
  deviceScaleFactor,
  isMobile,
  hasTouch,
  userAgent,
});

const ORIENTATIONS = [
  { name: 'portrait', device: pick(devices['Pixel 7']!) },
  { name: 'landscape', device: pick(devices['Pixel 7 landscape']!) },
] as const;

async function shot(page: Page, name: string, fullPage = false) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}${name}.jpg`, fullPage, scale: 'css', type: 'jpeg', quality: 70 });
}

/** 元素整個落在目前視窗內（不用捲動就看得到、按得到）。 */
async function expectInViewport(page: Page, locator: import('@playwright/test').Locator, what: string) {
  const box = await locator.boundingBox();
  const vp = page.viewportSize()!;
  expect(box, `${what} 應該在畫面上`).not.toBeNull();
  expect(box!.y, `${what} 上緣`).toBeGreaterThanOrEqual(-1);
  expect(box!.y + box!.height, `${what} 下緣`).toBeLessThanOrEqual(vp.height + 1);
  expect(box!.x, `${what} 左緣`).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, `${what} 右緣`).toBeLessThanOrEqual(vp.width + 1);
  // 中心點沒有被其他東西（例如固定的操作列）蓋住
  const covered = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !(hit && (el === hit || el.contains(hit)));
  });
  expect(covered, `${what} 不應被蓋住`).toBe(false);
}

async function expectNoSideScroll(page: Page) {
  const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(sw, '不應出現左右捲動').toBeLessThanOrEqual(iw + 1);
}

/** 畫面上看得到、可按的按鈕（電腦版與手機版各自的位置都可能有同名按鈕）。 */
const visibleButton = (page: Page, name: RegExp) => page.getByRole('button', { name }).filter({ visible: true }).first();

for (const o of ORIENTATIONS) {
  test.describe(o.name, () => {
    test.use(o.device);

    test(`${o.name}：USB 連線前後`, async ({ page }) => {
      await page.goto('/?serial');
      await expect(page.getByTestId('serial-connect-btn')).toBeVisible();
      await expectNoSideScroll(page);
      await expectInViewport(page, page.getByTestId('serial-connect-btn'), '連接 ESP32');
      await shot(page, `${o.name}-1-usb-disconnected`);
    });

    test(`${o.name}：假 USB 已連線、預熱`, async ({ page }) => {
      const u = ui(page);
      await installSerialMock(page, { bt: 26, rise: 0.8 });
      await page.goto('/?serial');
      await page.getByTestId('serial-connect-btn').click();
      await expect(page.getByTestId('serial-fw')).toHaveText('韌體 V0.4 · °C 已確認', { timeout: 10_000 });
      await expectNoSideScroll(page);
      await expectInViewport(page, visibleButton(page, /^開始監測$/), '開始監測');
      await shot(page, `${o.name}-2-usb-connected-idle`);
      await visibleButton(page, /^開始監測$/).click();
      await expect(u.state).toHaveText('預熱監測');
      await page.waitForTimeout(2500);
      await expectInViewport(page, visibleButton(page, /^入豆/), '入豆');
      await shot(page, `${o.name}-3-usb-preheat`);
    });

    test(`${o.name}：展示模式烘焙流程`, async ({ page }) => {
      test.setTimeout(120_000);
      const u = ui(page);
      await page.goto('/?demo');
      await page.getByRole('radio', { name: '20×' }).click();
      await visibleButton(page, /^開始監測$/).click();
      await expect(u.state).toHaveText('預熱監測');
      await page.waitForTimeout(1500);
      await visibleButton(page, /^入豆/).click();
      await expect(u.state).toHaveText('烘焙中');
      for (const [ev, wait] of [
        [/^回溫點/, 4000],
        [/^轉黃/, 9000],
        [/^一爆(?!結束)/, 8000],
      ] as const) {
        await page.waitForTimeout(wait);
        const b = visibleButton(page, ev);
        await expect(b).toBeEnabled();
        await b.click();
      }
      await page.waitForTimeout(3000);
      await page.evaluate(() => window.scrollTo(0, 0));

      // 烘焙中不用捲動：豆溫、RoR、曲線、全部事件鈕與下豆都在畫面上
      const dock = page.getByRole('region', { name: '快捷按鈕' });
      await expect(dock).toBeVisible();
      await expectNoSideScroll(page);
      await expectInViewport(page, page.getByTestId('readout-bt'), 'BT 讀數');
      await expectInViewport(page, page.locator('.readout.ror'), 'RoR 讀數');
      for (const name of [/^回溫點/, /^轉黃/, /^一爆(?!結束)/, /^一爆結束/, /^二爆(?!結束)/, /^二爆結束/, /^下豆/]) {
        const b = dock.getByRole('button', { name });
        await expectInViewport(page, b, `操作列按鈕 ${name.source}`);
        const h = (await b.boundingBox())!.height;
        expect(h, `${name.source} 按鈕高度`).toBeGreaterThanOrEqual(38);
      }
      const chart = page.locator('.chart');
      const chartBox = (await chart.boundingBox())!;
      const dockBox = (await dock.boundingBox())!;
      expect(chartBox.height, '曲線高度').toBeGreaterThanOrEqual(o.name === 'landscape' ? 260 : 200);
      if (o.name === 'portrait') {
        expect(chartBox.y + chartBox.height, '曲線不被操作列蓋住').toBeLessThanOrEqual(dockBox.y + 1);
      } else {
        expect(chartBox.x + chartBox.width, '曲線在操作列左邊').toBeLessThanOrEqual(dockBox.x + 1);
      }
      // 「操作」面板在手機只留火力／風門紀錄，不重複事件鈕
      await expect(u.actions.getByRole('button', { name: /^下豆/ })).toBeHidden();
      await expect(u.actions.getByRole('button', { name: '紀錄' }).first()).toBeAttached();

      await shot(page, `${o.name}-4-roasting`);
      await shot(page, `${o.name}-4-roasting-full`, true);

      // 捲到最下面（火力／風門、資訊卡）時，豆溫仍黏在畫面上
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(200);
      await expectInViewport(page, page.getByTestId('readout-bt'), '捲動後的 BT 讀數');
      await shot(page, `${o.name}-4b-roasting-scrolled`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await visibleButton(page, /^下豆/).click();
      await expect(u.state).toHaveText('冷卻');
      await shot(page, `${o.name}-5-cooling`);
      await visibleButton(page, /^冷卻完成/).click();
      await expect(u.state).toHaveText('完成');
      await shot(page, `${o.name}-6-done`);
    });
  });
}

test('電腦版：烘焙中（對照用）', async ({ page }) => {
  test.setTimeout(60_000);
  const u = ui(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?demo');
  await page.getByRole('radio', { name: '20×' }).click();
  await u.startButton.click();
  await page.waitForTimeout(1500);
  await u.eventButton('入豆').click();
  await page.waitForTimeout(8000);
  // 電腦版維持原本右側「操作」面板，不出現手機操作列
  await expect(page.getByRole('region', { name: '快捷按鈕' })).toBeHidden();
  await expect(u.eventButton('下豆')).toBeVisible();
  await shot(page, 'desktop-roasting');
  writeFileSync(`${SHOTS}README.txt`, '模擬資料截圖，非實測。\n');
});
