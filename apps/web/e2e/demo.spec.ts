import { expect, TEMP, test, ui } from './support';

/** 展示模式冒煙測試：`?demo` 不連任何裝置，瀏覽器內執行虛擬裝置。 */
test('展示模式：標示模擬資料、可開始監測並入豆', async ({ page }) => {
  const u = ui(page);
  await page.goto('/?demo');
  const bar = page.getByRole('region', { name: '展示模式' });
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('非實測');
  await expect(u.simBadge).toBeVisible();
  await expect(u.link).toHaveText('已連線');

  await bar.getByRole('radio', { name: '20×' }).click();
  await expect(bar.getByRole('radio', { name: '20×' })).toHaveAttribute('aria-checked', 'true');

  await u.startButton.click();
  await expect(u.state).toHaveText('預熱監測');
  await expect(u.readout('bt')).toHaveText(TEMP);
  await u.eventButton('入豆').click();
  await expect(u.state).toHaveText('烘焙中');
  await expect(u.eventItems).toHaveText([/入豆$/]);
});
