import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { PlatformProvider } from '../../platform/PlatformContext.tsx';
import type { PlatformAdapter } from '../../platform/types.ts';
import { createFakeLibraryPlatform } from '../../test/fakePlatform.ts';
import { memoryCloudFolder } from '../../test/memoryCloudFolder.ts';
import { BOOKS, FILES } from '../../test/syncDevice.ts';
import { LibraryGate } from './LibraryGate.tsx';

function renderGate(platform: PlatformAdapter) {
  return render(
    <PlatformProvider adapter={platform}>
      <QueryClientProvider client={new QueryClient()}>
        <LibraryGate>
          <p>The app</p>
        </LibraryGate>
      </QueryClientProvider>
    </PlatformProvider>,
  );
}

describe('LibraryGate', () => {
  it('shows the app once the library is open', async () => {
    const platform = await createFakeLibraryPlatform(BOOKS, FILES);
    Object.assign(platform.source, { syncFiles: memoryCloudFolder().device() });
    renderGate(platform);
    expect(screen.getByText('Opening your library…')).toBeInTheDocument();
    expect(await screen.findByText('The app')).toBeInTheDocument();
  });

  it('waits for the folder when it can’t be read, and tries again', async () => {
    const platform = await createFakeLibraryPlatform(BOOKS, FILES);
    const files = memoryCloudFolder().device();
    const list = files.list;
    files.list = async () => {
      throw new Error('The drive is offline');
    };
    Object.assign(platform.source, { syncFiles: files });
    renderGate(platform);
    expect(await screen.findByText('The drive is offline')).toBeInTheDocument();
    expect(screen.queryByText('The app')).not.toBeInTheDocument();

    files.list = list;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('The app')).toBeInTheDocument();
  });

  it('asks for access again, then opens', async () => {
    const platform = await createFakeLibraryPlatform(BOOKS, FILES);
    Object.assign(platform.source, { syncFiles: memoryCloudFolder().device() });
    platform.source.permission = 'prompt';
    renderGate(platform);
    await userEvent.click(await screen.findByRole('button', { name: 'Allow access' }));
    expect(await screen.findByText('The app')).toBeInTheDocument();
  });

  it('says when changes can’t be saved', async () => {
    const platform = await createFakeLibraryPlatform(BOOKS, FILES);
    Object.assign(platform.source, {
      syncFiles: { ...memoryCloudFolder().device(), readOnly: true },
    });
    renderGate(platform);
    expect(
      await screen.findByText(/This browser can’t save changes to the library folder/),
    ).toBeInTheDocument();
  });
});
