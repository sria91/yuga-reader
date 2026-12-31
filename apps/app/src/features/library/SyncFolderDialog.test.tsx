import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { saveLibrary } from '../../library/folderLibrary.ts';
import { createLibrary } from '../../library/library.ts';
import { syncOnce } from '../../sync/engine.ts';
import { folderTransport } from '../../sync/folderTransport.ts';
import { createFakeLibraryPlatform } from '../../test/fakePlatform.ts';
import { memoryCloudFolder } from '../../test/memoryCloudFolder.ts';
import { renderWithProviders } from '../../test/render.tsx';
import { BOOKS, FILES } from '../../test/syncDevice.ts';
import { SyncFolderDialog } from './SyncFolderDialog.tsx';

async function device(cloud: ReturnType<typeof memoryCloudFolder>, os: string) {
  const platform = await createFakeLibraryPlatform(BOOKS, FILES);
  const files = cloud.device();
  Object.assign(platform.source, { syncFiles: files });
  Object.assign(platform, { info: async () => ({ kind: 'desktop', os, coreVersion: '0' }) });
  const library = createLibrary(platform);
  await library.scan();
  const [book] = await library.listBooks();
  await library.tagBooks([book!.id], os, true);
  await syncOnce(library.sync, folderTransport(files, await library.sync.node()));
  await saveLibrary(platform.db, library.sync, files, { os });
  return platform;
}

describe('SyncFolderDialog', () => {
  it('lists the devices, tidies this one and forgets another', async () => {
    const cloud = memoryCloudFolder();
    const mac = await device(cloud, 'macos');
    await device(cloud, 'android');
    cloud.deliver();
    const user = userEvent.setup();
    await renderWithProviders(<SyncFolderDialog onClose={() => {}} />, mac);

    const list = await screen.findByRole('list', { name: 'Devices' });
    const [self, phone] = within(list).getAllByRole('listitem');
    expect(self).toHaveTextContent('Mac (this device)');
    expect(phone).toHaveTextContent('Android device');

    await user.click(within(self!).getByRole('button', { name: 'Tidy up' }));
    expect(await screen.findByText(/^Tidied:/)).toBeInTheDocument();

    await user.click(within(phone!).getByRole('button', { name: 'Forget…' }));
    await user.click(screen.getByRole('button', { name: 'Forget it' }));
    expect(await screen.findByText(/^Forgot the Android device\./)).toBeInTheDocument();
    expect(within(list).queryByText('Android device')).not.toBeInTheDocument();
  });
});
