import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { migrate } from '@yuga/db';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { refuseStrayFileDrops } from './features/library/refuseStrayFileDrops.ts';
import { PlatformProvider } from './platform/PlatformContext.tsx';
import { createPlatformAdapter } from './platform/index.ts';
import './index.css';

refuseStrayFileDrops();

const queryClient = new QueryClient();
const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('#root element missing');
const root = createRoot(rootElement);

createPlatformAdapter()
  .then(async (adapter) => {
    await migrate(adapter.db);
    return adapter;
  })
  .then(
    (adapter) =>
      root.render(
        <StrictMode>
          <PlatformProvider adapter={adapter}>
            <QueryClientProvider client={queryClient}>
              <App />
            </QueryClientProvider>
          </PlatformProvider>
        </StrictMode>,
      ),
    (error: unknown) => {
      console.error(error);
      root.render(
        <main role="alert" style={{ padding: '2rem', fontFamily: 'system-ui' }}>
          <h1>Yuga Reader could not open its library</h1>
          <p>{error instanceof Error ? error.message : String(error)}</p>
        </main>,
      );
    },
  );
