import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createConnection } from './connection';
import './styles.css';

void createConnection().then((conn) => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App conn={conn} />
    </StrictMode>,
  );
});
