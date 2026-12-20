import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { PlatformProvider } from './platform/PlatformContext.tsx';
import { createPlatformAdapter } from './platform/index.ts';
import './index.css';

const queryClient = new QueryClient();
const root = document.getElementById('root');
if (!root) throw new Error('#root element missing');

createRoot(root).render(
  <StrictMode>
    <PlatformProvider adapter={createPlatformAdapter()}>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </PlatformProvider>
  </StrictMode>,
);
