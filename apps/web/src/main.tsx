import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createConnection, type Connection } from './connection';
import './styles.css';

void createConnection().then((conn) => {
  // 僅開發模式：讓 Playwright E2E 讀取本地副本檢查序號與去重（正式建置不含此段）
  if (import.meta.env.DEV) (window as unknown as { __roastlab?: Connection }).__roastlab = conn;
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App conn={conn} />
    </StrictMode>,
  );
});
