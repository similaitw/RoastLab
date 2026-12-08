import { expect, expectContiguousUnique, snapshot, TEMP, test, ui } from './support';

test.describe('感測器故障（單通道 BT）', () => {
  // 5 倍速：批次第 10–25 秒（真實約 2–5 秒）BT 斷偶
  test.use({ simArgs: ['--manual', '--speed', '5', '--fault', 'bt-open@10-25'] });

  test('BT 斷偶時顯示警示且不當作 0°C，恢復後警示消失', async ({ page, sim }) => {
    const u = ui(page);
    await page.goto(`/?ws=${sim.url}`);
    await expect(u.link).toHaveText('已連線');
    await u.startButton.click();
    await expect(u.readout('bt')).toHaveText(TEMP);

    await expect(u.readout('bt')).toHaveText('斷偶');
    await expect(page.getByText('BT 斷偶')).toBeVisible();

    await expect(u.readout('bt')).toHaveText(TEMP);
    await expect(page.getByText('BT 斷偶')).toHaveCount(0);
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
    await expect.poll(async () => (await snapshot(page)).sampleSeqs.length).toBeGreaterThan(14);

    const s = await snapshot(page);
    expect(s.duplicates).toBeGreaterThan(0);
    expect(s.received - s.duplicates).toBe(s.sampleSeqs.length + s.eventSeqs.length);
    expectContiguousUnique(s);
    await expect(u.gaps).toHaveText('無');
  });
});
