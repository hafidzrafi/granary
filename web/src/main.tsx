import { APP_VERSION } from '@granary/shared';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

const rootElement = document.getElementById('root');
if (rootElement !== null) {
  createRoot(rootElement).render(
    <StrictMode>
      <main>Granary v{APP_VERSION}</main>
    </StrictMode>,
  );
}
