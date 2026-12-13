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
  await page.screenshot({ path: `${SHOTS}${name}.png`, fullPage });
}

/** 畫面上看得到、可按的按鈕（電腦版與手機版各自的位置都可能有同名按鈕）。 */
const visibleButton = (page: Page, name: RegExp) => page.getByRole('button', { name }).filter({ visible: true }).first();

for (const o of ORIENTATIONS) {
  test.describe(o.name, () => {
    test.use(o.device);

    test(`${o.name}：USB 連線前後`, async ({ page }) => {
      await page.goto('/?serial');
      await expect(page.getByTestId('serial-connect-btn')).toBeVisible();
      await shot(page, `${o.name}-1-usb-disconnected`);
    });

    test(`${o.name}：假 USB 已連線、預熱`, async ({ page }) => {
      const u = ui(page);
      await installSerialMock(page, { bt: 26, rise: 0.8 });
      await page.goto('/?serial');
      await page.getByTestId('serial-connect-btn').click();
      await expect(page.getByTestId('serial-fw')).toHaveText('韌體 V0.4 · °C 已確認', { timeout: 10_000 });
      await shot(page, `${o.name}-2-usb-connected-idle`);
      await visibleButton(page, /^開始監測$/).click();
      await expect(u.state).toHaveText('預熱監測');
      await page.waitForTimeout(2500);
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
      await shot(page, `${o.name}-4-roasting`);
      await shot(page, `${o.name}-4-roasting-full`, true);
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
  await shot(page, 'desktop-roasting');
  writeFileSync(`${SHOTS}README.txt`, '模擬資料截圖，非實測。\n');
});
