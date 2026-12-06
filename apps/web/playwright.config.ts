import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { SIM_PORT, WEB_PORT } from './e2e/ports';

/**
 * Web 介面端對端測試：Vite 開發伺服器 + 模擬器 WebSocket（皆為模擬資料，非實測）。
 * 埠號刻意避開 `pnpm dev:sim` 的 8765 與 Vite 預設 5173，避免與手動開發中的伺服器衝突。
 */
const root = fileURLToPath(new URL('../..', import.meta.url));
const CI = !!process.env.CI;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  // 主流程共用 webServer 的模擬器（有狀態），因此依序執行
  fullyParallel: false,
  workers: 1,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    // 本機以 --trace off 執行；CI 失敗時保留 trace 方便除錯
    trace: CI ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // 等同 `pnpm dev:sim`（--manual：由網頁下命令），只換埠號
      command: `node_modules/.bin/tsx simulator/src/cli.ts --ws ${SIM_PORT} --manual`,
      cwd: root,
      port: SIM_PORT,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
      timeout: 30_000,
    },
    {
      command: `pnpm --filter @roastlab/web exec vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      cwd: root,
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
