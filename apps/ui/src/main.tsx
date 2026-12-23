import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/desk.css';
import App from './App';
import { createAppCoreClient } from './core/create-client';

void createAppCoreClient().then((client) => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App client={client} />
    </StrictMode>,
  );
});
