import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@inkvero/pdf-editor/style.css';
import '@inkvero/pdf-viewer/style.css';
import './dev.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
