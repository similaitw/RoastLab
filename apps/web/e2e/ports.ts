/** 刻意避開 `pnpm dev:sim` 的 8765 與 Vite 預設 5173，避免與手動開發中的伺服器衝突。 */
export const SIM_PORT = 18765;
export const WEB_PORT = 5199;
