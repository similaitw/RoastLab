import type { Page } from '@playwright/test';
import { SIM_PORT } from './ports';
import { expect, expectContiguousUnique, snapshot, TEMP, test, ui } from './support';

/**
 * 主流程：真正的 WebSocket 連到 webServer 啟動的模擬器（等同 `pnpm dev:sim`，只換埠號）。
 * 模擬器有狀態且整個測試執行期間共用，因此開始前先把它帶回「待機」，結束時也重設回待機。
 */
async function driveToIdle(page: Page): Promise<void> {
  const u = ui(page);
  for (let i = 0; i < 6; i++) {
    const state = await u.state.textContent();
    if (state === '待機') return;
    const next =
      state === '預熱監測' ? u.eventButton('入豆') : state === '烘焙中' ? u.eventButton('下豆') : state === '冷卻' ? u.eventButton('冷卻完成') : u.resetButton;
    await next.click();
    await expect(u.state).not.toHaveText(state ?? '');
  }
  await expect(u.state).toHaveText('待機');
}

test('開始監測 → 依序標記里程碑 → 完成並重設（真實 WebSocket）', async ({ page }) => {
  const u = ui(page);
  await page.goto(`/?ws=ws://127.0.0.1:${SIM_PORT}`);
  await expect(u.link).toHaveText('已連線');
  await expect(u.simBadge).toBeVisible();
  await expect(u.state).not.toHaveText('');
  await driveToIdle(page);

  await expect(u.startButton).toBeEnabled();
  await u.startButton.click();
  await expect(u.state).toHaveText('預熱監測');
  // 三通道讀值皆為有效溫度（模擬資料）
  await expect(u.readout('bt')).toHaveText(TEMP);
  await expect(u.readout('et')).toHaveText(TEMP);
  await expect(u.readout('xt')).toHaveText(TEMP);

  await u.eventButton('入豆').click();
  await expect(u.state).toHaveText('烘焙中');
  await expect(u.toast).toHaveText('已記錄 入豆');

  // 設定值事件：火力 80%
  const power = u.actions.locator('form', { has: page.getByRole('textbox', { name: '火力', exact: true }) });
  await power.getByRole('textbox', { name: '火力', exact: true }).fill('80');
  await power.getByRole('button', { name: '紀錄' }).click();
  await expect(u.toast).toHaveText('已記錄 火力 80');

  for (const label of ['回溫點', '轉黃', '一爆']) {
    await u.eventButton(label).click();
    await expect(u.toast).toHaveText(`已記錄 ${label}`);
    // 已標記的按鈕顯示 ✓ 與時間，且不可再按
    await expect(u.eventButton(label)).toContainText('✓');
    await expect(u.eventButton(label)).toBeDisabled();
  }

  await u.eventButton('下豆').click();
  await expect(u.state).toHaveText('冷卻');
  await u.eventButton('冷卻完成').click();
  await expect(u.state).toHaveText('完成');

  // 事件紀錄：最新在上
  await expect(u.eventItems).toHaveText([/冷卻完成$/, /下豆$/, /一爆$/, /轉黃$/, /回溫點$/, /火力 80$/, /入豆$/]);
  await expect(u.gaps).toHaveText('無');
  await expect(u.lost).toHaveText('無');

  const s = await snapshot(page);
  expect(s.sessionId).not.toBeNull();
  expect(s.eventNames).toEqual(['CHARGE', 'POWER', 'TP', 'DRY_END', 'FC_START', 'DROP', 'COOL_END']);
  expect(s.sampleSeqs.length).toBeGreaterThan(0);
  expect(s.duplicates).toBe(0);
  expectContiguousUnique(s);

  await u.resetButton.click();
  await expect(u.state).toHaveText('待機');
  await expect(u.startButton).toBeVisible();
});
