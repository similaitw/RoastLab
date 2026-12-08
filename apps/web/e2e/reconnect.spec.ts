import type { WebSocketRoute } from '@playwright/test';
import { expect, expectContiguousUnique, snapshot, test, ui } from './support';

/**
 * 斷線重連：以 Playwright routeWebSocket 代理到真正的模擬器 WebSocket，紀錄雙向訊息；
 * 強制關閉連線後，網頁自動重連並以 after_seq 向裝置補傳缺漏，且不出現重複樣本。
 */
test.use({ simArgs: ['--manual', '--speed', '5'] });

interface Logged {
  conn: number;
  msg: Record<string, unknown> & { type: string };
}

test('斷線後自動重連，以 after_seq 補傳且無重複樣本', async ({ page, sim }) => {
  const u = ui(page);
  const toServer: Logged[] = [];
  const toPage: Logged[] = [];
  let connections = 0;
  let current: { page: WebSocketRoute; server: WebSocketRoute } | null = null;

  await page.routeWebSocket(new RegExp(`:${sim.port}/?$`), (ws) => {
    const conn = ++connections;
    const server = ws.connectToServer();
    current = { page: ws, server };
    ws.onMessage((m) => {
      toServer.push({ conn, msg: JSON.parse(String(m)) });
      server.send(m);
    });
    server.onMessage((m) => {
      toPage.push({ conn, msg: JSON.parse(String(m)) });
      ws.send(m);
    });
  });

  await page.goto(`/?ws=${sim.url}`);
  await expect(u.link).toHaveText('已連線');
  await u.startButton.click();
  await u.eventButton('入豆').click();
  await expect(u.state).toHaveText('烘焙中');
  await expect.poll(async () => (await snapshot(page)).sampleSeqs.length).toBeGreaterThanOrEqual(10);
  const firstConn = connections;

  // 強制斷線（頁面端與模擬器端都關閉）
  const route = current!;
  await route.page.close({ code: 1001, reason: 'e2e 模擬斷線' });
  await route.server.close();
  await expect(u.link).toHaveText('重連中');
  await expect(u.actions.getByText(/未連線：按鈕暫停/)).toBeVisible();
  await expect(u.eventButton('轉黃')).toBeDisabled();

  // 斷線期間本地副本凍結；記下最後連續序號
  const before = await snapshot(page);
  expect(before.link).toBe('closed');
  expect(before.gaps).toEqual([]);
  const afterSeq = before.afterSeq!;
  expect(afterSeq).toBeGreaterThanOrEqual(10);

  // 自動重連（用戶端每 2 秒重試）
  await expect(u.link).toHaveText('已連線');
  expect(connections).toBe(firstConn + 1);

  // 重連後送出 history_request，after_seq 等於斷線前最後連續序號
  await expect.poll(() => toServer.filter((l) => l.conn === connections && l.msg.type === 'history_request').length).toBe(1);
  const req = toServer.find((l) => l.conn === connections && l.msg.type === 'history_request')!.msg;
  expect(req.after_seq).toBe(afterSeq);
  expect(req.session_id).toBe(before.sessionId);

  // 模擬器回覆 history_chunk（從 after_seq + 1 開始）與 history_end，且沒有遺失
  await expect.poll(() => toPage.some((l) => l.msg.type === 'history_end' && l.msg.request_id === req.request_id)).toBe(true);
  const chunks = toPage.filter((l) => l.msg.type === 'history_chunk' && l.msg.request_id === req.request_id);
  const backfilled = chunks.flatMap((l) => l.msg.records as { seq: number }[]).map((r) => r.seq);
  expect(backfilled.length, '斷線期間應有缺漏資料需補傳').toBeGreaterThan(0);
  expect(backfilled[0]).toBe(afterSeq + 1);
  const end = toPage.find((l) => l.msg.type === 'history_end' && l.msg.request_id === req.request_id)!.msg;
  expect(end.missing).toEqual([]);

  await expect(u.gaps).toHaveText('無');
  await expect(u.lost).toHaveText('無');

  // 重連後命令照常運作
  await u.eventButton('轉黃').click();
  await expect(u.toast).toHaveText('已記錄 轉黃');

  const after = await snapshot(page);
  expect(after.sessionId).toBe(before.sessionId);
  expect(after.gaps).toEqual([]);
  // 補傳的序號都在本地副本中，且全部樣本／事件序號連續、不重複
  const have = new Set([...after.sampleSeqs, ...after.eventSeqs]);
  for (const seq of backfilled) expect(have.has(seq)).toBe(true);
  expectContiguousUnique(after);
  expect(after.eventNames).toEqual(['CHARGE', 'DRY_END']);
});
