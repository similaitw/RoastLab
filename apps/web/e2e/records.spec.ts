import { expect, test } from './support';

/**
 * 紀錄儲存 × 參考曲線整合（展示模式，模擬資料）：
 * 自動烘焙完成 → 自動存進 IndexedDB → 在紀錄列表看到 → 選為參考曲線 → 重新整理後參考仍在。
 */
test('烘焙完成自動存檔，可從紀錄選為參考曲線並在重新整理後保留', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/?demo');
  const bar = page.getByRole('region', { name: '展示模式' });
  await bar.getByRole('radio', { name: '20×' }).click();
  await bar.getByRole('switch').check();

  // 20 倍速跑完整批（含冷卻）後自動存檔
  await expect(page.locator('.badge.saved')).toBeVisible({ timeout: 200_000 });

  await page.getByRole('button', { name: '烘焙紀錄' }).click();
  const items = page.locator('.history-item');
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('模擬');
  await page.keyboard.press('Escape');

  await page.getByTestId('ref-picker').click();
  await page.locator('.ref-list button').first().click();
  await expect(page.getByTestId('ref-picker')).toContainText('參考：');
  await expect(page.getByTestId('ref-picker')).toContainText('模擬');
  await expect(page.getByTestId('ref-readout')).toBeVisible();

  // 紀錄在 IndexedDB、選定的參考 id 在偏好設定，重新整理後應自動載回
  await page.reload();
  await expect(page.getByTestId('ref-picker')).toContainText('參考：', { timeout: 15_000 });
  await page.getByRole('button', { name: '烘焙紀錄' }).click();
  await expect(page.locator('.history-item')).toHaveCount(1);
});
