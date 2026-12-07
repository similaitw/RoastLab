import { expect, expectContiguousUnique, snapshot, TEMP, test, ui } from './support';

test.describe('感測器故障', () => {
  // 5 倍速：批次第 10–25 秒（真實約 2–5 秒）XT 斷偶
  test.use({ simArgs: ['--manual', '--speed', '5', '--fault', 'xt-open@10-25'] });

  test('XT 斷偶時顯示警示，不影響其他通道，恢復後警示消失', async ({ page, sim }) => {
    const u = ui(page);
    await page.goto(`/?ws=${sim.url}`);
    await expect(u.link).toHaveText('已連線');
    await u.startButton.click();
    await expect(u.readout('xt')).toHaveText(TEMP);

    await expect(u.readout('xt')).toHaveText('斷偶');
    await expect(page.getByText('XT 斷偶')).toBeVisible();
    // 其他通道照常顯示有效值（缺值不轉為零）
    await expect(u.readout('bt')).toHaveText(TEMP);
    await expect(u.readout('et')).toHaveText(TEMP);

    await expect(u.readout('xt')).toHaveText(TEMP);
    await expect(page.getByText('XT 斷偶')).toHaveCount(0);
  });
});

test.describe('重複傳送故障', () => {
  test.use({ simArgs: ['--manual', '--speed', '5', '--fault', 'dup@1-6'] });

  test('重複的即時資料被丟棄，本地副本序號不重複', async ({ page, sim }) => {
    const u = ui(page);
    await page.goto(`/?ws=${sim.url}`);
    await expect(u.link).toHaveText('已連線');
    await u.startButton.click();
    await expect.poll(async () => Number(await u.duplicates.textContent())).toBeGreaterThan(0);
    // 等故障區間結束（批次 6 秒後的樣本出現）
    await expect.poll(async () => (await snapshot(page)).sampleSeqs.length).toBeGreaterThan(14);

    const s = await snapshot(page);
    expect(s.duplicates).toBeGreaterThan(0);
    expect(s.received - s.duplicates).toBe(s.sampleSeqs.length + s.eventSeqs.length);
    expectContiguousUnique(s);
    await expect(u.gaps).toHaveText('無');
  });
});
