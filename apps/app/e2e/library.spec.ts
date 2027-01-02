import AxeBuilder from '@axe-core/playwright';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { corpus, libraryFolder } from './libraryFolder.ts';

const VOYAGE = 'core/synthetic-epub3.epub';

/** Opens the book and pages on to Chapter Two; returns the progress shown there. */
async function readIntoChapterTwo(page: Page) {
  await page.getByRole('button', { name: /The Synthetic Voyage/ }).click();
  const footer = page.locator('footer');
  await expect(footer).toContainText('Chapter One');
  for (let i = 0; i < 15 && !(await footer.textContent())?.includes('Chapter Two'); i++) {
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.waitForTimeout(250);
  }
  await expect(footer).toContainText('Chapter Two');
  return page.getByTestId('reader-progress').textContent();
}

test('asks for a library folder on first run', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
  // First load starts the SQLite worker and WASM core; allow for a cold start under parallel load.
  await expect(page.getByText('Choose your library folder')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/^web · web · core \d+\.\d+\.\d+$/)).toBeVisible();
});

test('scans the chosen folder recursively and keeps it after reload', async ({
  page,
}, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('Fiction/Adventure/voyage.epub', VOYAGE);
  await folder.put('Fiction/notes.txt', Buffer.from('not a book'));
  await folder.put('.hidden/secret.epub', 'hostile/scripted-content.epub');
  await folder.choose();

  await expect(page.getByRole('status')).toHaveText('1 book added.');
  await expect(page.getByTestId('library-folder-name')).toHaveText('Books');
  const book = page.getByRole('article').filter({ hasText: 'The Synthetic Voyage' });
  await expect(book.getByText('Ada Example')).toBeVisible();
  // The book's 60x90 PNG cover is cached as a JPEG thumbnail (never upscaled).
  await expect(book.locator('img')).toHaveJSProperty('naturalWidth', 60);
  const coverType = await book
    .locator('img')
    .evaluate(async (img: HTMLImageElement) => (await (await fetch(img.src)).blob()).type);
  expect(coverType).toBe('image/jpeg');

  await folder.save();
  // Firefox and WebKit can't save to the folder: a reload starts over (see the read-only test).
  if (!folder.remembersAccess) return;
  await page.reload();
  await expect(page.getByRole('button', { name: /The Synthetic Voyage/ })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole('article')).toHaveCount(1);
  // No scan on start: only by hand, which finds nothing new.
  await expect(page.getByRole('status')).toBeEmpty();
  await folder.rescan();
  await expect(page.getByRole('status')).toHaveText('Library is up to date.');
});

test('the Library button goes back to the search and the place in it', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 640 });
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('a.epub', VOYAGE);
  await folder.put('b.epub', 'hostile/scripted-content.epub');
  await folder.put('c.epub', 'hostile/external-links.epub');
  await folder.choose();
  await page.getByRole('searchbox', { name: 'Search library' }).fill('Ada');
  await expect(page.getByRole('article')).toHaveCount(3);

  const last = page.getByRole('article').last().getByRole('button').first();
  await last.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  const shownAt = (await last.boundingBox())!.y;
  await last.click();
  await expect(page.getByTestId('reader-progress')).toHaveText(/\d/);
  await page.getByRole('button', { name: 'Library' }).click();

  await expect(page.getByRole('searchbox', { name: 'Search library' })).toHaveValue('Ada');
  // The book is where it was on the screen.
  await expect
    .poll(async () => Math.round((await last.boundingBox())?.y ?? -1))
    .toBe(Math.round(shownAt));
});

test('keeps the header and the toolbar at the top as the books scroll', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 640 });
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('a.epub', VOYAGE);
  await folder.put('b.epub', 'hostile/scripted-content.epub');
  await folder.put('c.epub', 'hostile/external-links.epub');
  await folder.choose();
  await expect(page.getByRole('article')).toHaveCount(3);

  const header = page.getByRole('banner');
  const search = page.getByRole('searchbox', { name: 'Search library' });
  await page.getByRole('article').last().scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  await expect
    .poll(async () => {
      const bar = (await header.boundingBox())!;
      const box = (await search.boundingBox())!;
      // The header at the top; the search box just below it, above the books scrolled under both.
      return { header: Math.round(bar.y), below: box.y >= bar.y + bar.height - 1 && box.y < 200 };
    })
    .toEqual({ header: 0, below: true });
  await expect(search).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Thumbnail view' })).toBeInViewport();

  // Wide, the collections pane beside the books stays below the header too.
  await page.setViewportSize({ width: 1100, height: 420 });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  const pane = page.getByRole('navigation', { name: 'Collections' });
  await expect
    .poll(async () => {
      const bar = (await header.boundingBox())!;
      const box = (await pane.boundingBox())!;
      return Math.abs(box.y - (bar.y + bar.height)) < 2;
    })
    .toBe(true);
  await expect(pane.getByRole('button', { name: /All books/ })).toBeInViewport();
});

test('a rescan adds new books and hides removed ones, which come back at their place', async ({
  page,
}, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('voyage.epub', VOYAGE);
  await folder.choose();
  await expect(page.getByRole('article')).toHaveCount(1);

  const progress = await readIntoChapterTwo(page);
  await page.getByRole('button', { name: 'Library' }).click();

  await folder.put('Hostile/scripts.epub', 'hostile/scripted-content.epub');
  await folder.remove('voyage.epub');
  await folder.rescan();
  await expect(page.getByRole('status')).toHaveText('1 book added · 1 no longer in the folder.');
  await expect(page.getByRole('button', { name: /Hostile Scripts/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /The Synthetic Voyage/ })).toBeHidden();

  // Back under another name in another folder: the same book, at the same place.
  await folder.put('Returned/The Voyage (copy).epub', VOYAGE);
  await folder.rescan();
  await expect(page.getByRole('status')).toHaveText('1 back.');
  await page.getByRole('button', { name: /The Synthetic Voyage/ }).click();
  await expect(page.locator('footer')).toContainText('Chapter Two');
  await expect(page.getByTestId('reader-progress')).toHaveText(progress!);
});

test('searches, sorts and filters the library, keeping the sort after reload', async ({
  page,
}, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('a.epub', VOYAGE);
  await folder.put('b.epub', 'hostile/external-links.epub');
  await folder.put('c.epub', 'hostile/scripted-content.epub');
  await folder.choose();
  await expect(page.getByRole('article')).toHaveCount(3);
  const titles = page.getByRole('article').locator('.font-medium');

  await page.getByRole('searchbox', { name: 'Search library' }).fill('voy');
  await expect(titles).toHaveText(['The Synthetic Voyage']);
  await page.getByRole('searchbox', { name: 'Search library' }).fill('ada host');
  await expect(titles).toHaveText(['Hostile Scripts']);
  await page.getByRole('searchbox', { name: 'Search library' }).fill('');

  // "The" is ignored when sorting by title.
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('Title');
  await expect(titles).toHaveText(['Hostile Scripts', 'Outbound Links', 'The Synthetic Voyage']);

  await page.getByRole('combobox', { name: 'Show' }).selectOption('Reading');
  await expect(page.getByText('No matching books')).toBeVisible();
  await page.getByRole('button', { name: 'Show all books' }).click();
  await expect(titles).toHaveCount(3);

  await folder.save();
  // Firefox and WebKit can't save to the folder: a reload starts over (see the read-only test).
  if (!folder.remembersAccess) return;
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Sort' })).toHaveValue('title', {
    timeout: 15_000,
  });
  await expect(titles).toHaveText(['Hostile Scripts', 'Outbound Links', 'The Synthetic Voyage']);
});

/** A solid-colour PNG, built here so the test needs no image fixtures. */
function png(width: number, height: number): Buffer {
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x80)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('edits a book’s details and cover, keeping them after reload', async ({ page }, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('voyage.epub', VOYAGE);
  await folder.choose();

  const card = page.getByRole('article').filter({ hasText: 'The Synthetic Voyage' });
  await card.hover();
  await card.getByRole('button', { name: 'Edit details' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit book details' });
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue('The Synthetic Voyage');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await dialog.getByRole('textbox', { name: 'Title' }).fill('The Edited Voyage');
  await dialog.getByRole('textbox', { name: 'Author 1' }).fill('Grace Example');
  await dialog.getByRole('textbox', { name: 'Series' }).fill('Voyages');
  await dialog.getByRole('spinbutton', { name: 'Number' }).fill('2');
  await dialog.getByRole('combobox', { name: 'Tags' }).fill('Sailing, Adventure');
  await dialog.getByLabel('Change cover…').setInputFiles({
    name: 'cover.png',
    mimeType: 'image/png',
    buffer: png(30, 45),
  });
  await expect(dialog.getByRole('img', { name: 'New cover' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  const edited = page.getByRole('article').filter({ hasText: 'The Edited Voyage' });
  await expect(edited.getByText('Grace Example')).toBeVisible();
  // The new cover, thumbnailed by the core (never upscaled).
  await expect(edited.locator('img')).toHaveJSProperty('naturalWidth', 30);
  await page.getByRole('searchbox', { name: 'Search library' }).fill('sailing');
  await expect(page.getByRole('article')).toHaveCount(1);

  await folder.save();
  // Firefox and WebKit can't save to the folder: a reload starts over (see the read-only test).
  if (!folder.remembersAccess) return;
  await page.reload();
  const again = page.getByRole('article').filter({ hasText: 'The Edited Voyage' });
  await expect(again.getByText('Grace Example')).toBeVisible({ timeout: 15_000 });
  await expect(again.locator('img')).toHaveJSProperty('naturalWidth', 30);
  // A rescan reads the file again, but keeps the edits.
  await folder.rescan();
  await expect(again.getByText('Grace Example')).toBeVisible();
});

test('a smart collection fills as books are tagged, and stays after reload', async ({
  page,
}, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('a.epub', VOYAGE);
  await folder.put('b.epub', 'hostile/external-links.epub');
  await folder.choose();
  await expect(page.getByRole('article')).toHaveCount(2);

  // "Unread, tag = sci-fi" (§6.2, journey 5).
  await page.getByRole('button', { name: 'New collection' }).click();
  const dialog = page.getByRole('dialog', { name: 'New collection' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Unread sci-fi');
  await dialog.getByRole('radio', { name: /match rules/ }).check();
  await dialog.getByRole('button', { name: 'Add rule' }).click();
  await dialog.getByRole('combobox', { name: 'Rule 2 value' }).fill('sci-fi');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('No books match the rules of “Unread sci-fi” yet')).toBeVisible();

  await page.getByRole('button', { name: 'All books' }).click();
  const voyage = page.getByRole('article').filter({ hasText: 'The Synthetic Voyage' });
  await voyage.hover();
  await voyage.getByRole('button', { name: 'Edit details' }).click();
  await page.getByRole('combobox', { name: 'Tags' }).fill('Sci-Fi');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.getByRole('button', { name: 'Unread sci-fi (smart)', exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('article')).toContainText('The Synthetic Voyage');

  await folder.save();
  // Firefox and WebKit can't save to the folder: a reload starts over (see the read-only test).
  if (!folder.remembersAccess) return;
  await page.reload();
  // The collection being shown is remembered too.
  await expect(
    page.getByRole('button', { name: 'Unread sci-fi (smart)', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect(page.getByRole('article')).toHaveCount(1);
});

test('selects several books and tags, collects and marks them at once', async ({
  page,
}, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('a.epub', VOYAGE);
  await folder.put('b.epub', 'hostile/external-links.epub');
  await folder.choose();
  await expect(page.getByRole('article')).toHaveCount(2);

  await page.getByRole('button', { name: 'Select' }).click();
  const bar = page.getByRole('region', { name: 'Selected books' });
  await bar.getByRole('button', { name: 'Select all 2' }).click();
  await expect(bar.getByTestId('selected-count')).toHaveText('2 books selected');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await bar.getByRole('button', { name: 'Tags…' }).click();
  const tags = page.getByRole('dialog', { name: 'Tags for 2 books' });
  await tags.getByRole('combobox', { name: 'Tag' }).fill('shelf');
  await tags.getByRole('button', { name: 'Add tag' }).click();
  await expect(bar.getByText('Tagged 2 books “shelf”.')).toBeVisible();

  await bar.getByRole('button', { name: 'Add to collection…' }).click();
  const collect = page.getByRole('dialog', { name: 'Add 2 books to a collection' });
  await collect.getByRole('textbox', { name: 'Name of the new collection' }).fill('Trip');
  await collect.getByRole('button', { name: 'Add' }).click();
  await expect(bar.getByText('Added 2 books to “Trip”.')).toBeVisible();

  await bar.getByRole('button', { name: 'Mark finished' }).click();
  await expect(bar.getByText('Marked 2 books finished.')).toBeVisible();
  await bar.getByRole('button', { name: 'Done' }).click();
  await expect(bar).toBeHidden();

  await page.getByRole('button', { name: 'Trip', exact: true }).click();
  await page.getByRole('combobox', { name: 'Show' }).selectOption('Finished');
  await page.getByRole('searchbox', { name: 'Search library' }).fill('shelf');
  await expect(page.getByRole('article')).toHaveCount(2);
});

test('leaves books added to the folder until Rescan', async ({ page }, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('a.epub', VOYAGE);
  await folder.choose();
  await expect(page.getByRole('article')).toHaveCount(1);

  await folder.put('More/b.epub', 'hostile/external-links.epub');
  // Long enough for a watched folder's change to have settled.
  await page.waitForTimeout(3000);
  await expect(page.getByRole('article')).toHaveCount(1);

  await folder.rescan();
  await expect(page.getByRole('article')).toHaveCount(2);
  await expect(page.getByRole('status')).toContainText('1 book added');
});

test('syncs with other devices through the library folder, where the browser can write', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Only Chromium can write to the folder.');
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('voyage.epub', VOYAGE);
  await folder.choose();
  // A change of this browser's own, to send.
  await readIntoChapterTwo(page);
  await page.getByRole('button', { name: 'Library' }).click();

  // Another device renamed the book: its changes arrive in its own sync file.
  const hash = createHash('sha256')
    .update(readFileSync(corpus(VOYAGE)))
    .digest('hex');
  const hlc = `${(Date.now() + 60_000).toString(36).padStart(9, '0')}.0000.otherdevice`;
  const op = { entity: 'book', key: hash, field: 'title', hlc, value: 'The Renamed Voyage' };
  await folder.put(
    '.yuga-sync/otherdevice/00000001-00000001.json',
    Buffer.from(JSON.stringify({ v: 1, device: 'otherdevice', ops: [op] })),
  );
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Sync now' }).click();
  await expect(page.getByRole('button', { name: /The Renamed Voyage/ })).toBeVisible();
  // Sync files stay out of the library.
  await expect(page.getByRole('article')).toHaveCount(1);

  // This browser's own changes went to a folder of its own.
  const devices = await page.evaluate(async () => {
    const books = await (await navigator.storage.getDirectory()).getDirectoryHandle('Books');
    const sync = await books.getDirectoryHandle('.yuga-sync');
    const names: string[] = [];
    for await (const name of (sync as unknown as { keys(): AsyncIterable<string> }).keys())
      names.push(name);
    return names.sort();
  });
  expect(devices).toHaveLength(2);
  expect(devices).toContain('otherdevice');
});

test('opens read-only where the browser can’t write the folder, keeping nothing', async ({
  page,
}, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  test.skip(folder.remembersAccess, 'Chromium can write to the folder.');
  await folder.open();
  await folder.put('voyage.epub', VOYAGE);
  await folder.choose();
  await expect(
    page.getByText(/This browser can’t save changes to the library folder/),
  ).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(1);

  // The library lives in the folder, and nothing was saved there: a reload starts over.
  await page.reload();
  await folder.regainAccess();
  await expect(page.getByText('No books yet')).toBeVisible({ timeout: 15_000 });
});

test('a removed book stays out of the library through reloads and rescans until restored', async ({
  page,
}, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('a.epub', VOYAGE);
  await folder.put('b.epub', 'hostile/external-links.epub');
  await folder.choose();
  await expect(page.getByRole('article')).toHaveCount(2);

  await page.getByRole('button', { name: 'Select' }).click();
  await page.getByRole('button', { name: /^The Synthetic Voyage/ }).click();
  const bar = page.getByRole('region', { name: 'Selected books' });
  await bar.getByRole('button', { name: 'Remove from library' }).click();
  await expect(bar.getByText(/the files stay in the folder/)).toBeVisible();
  await bar.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('article')).toHaveCount(1);

  await folder.save();
  // Firefox and WebKit can't save to the folder: a reload starts over (see the read-only test).
  if (!folder.remembersAccess) return;
  await page.reload();
  await folder.rescan();
  await expect(page.getByRole('status')).toContainText('up to date', { timeout: 15_000 });
  await expect(page.getByRole('article')).toHaveCount(1);

  await page.getByRole('combobox', { name: 'Show' }).selectOption('Removed');
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('article')).toContainText('The Synthetic Voyage');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole('button', { name: 'Select' }).click();
  await bar.getByRole('button', { name: 'Select all 1' }).click();
  await bar.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('No removed books')).toBeVisible();
  await page.getByRole('combobox', { name: 'Show' }).selectOption('All books');
  await expect(page.getByRole('article')).toHaveCount(2);
});

test('deletes a removed book from the disk, where the browser can write the folder', async ({
  page,
}, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('Sea/a.epub', VOYAGE);
  await folder.put('b.epub', 'hostile/external-links.epub');
  await folder.choose();
  await expect(page.getByRole('article')).toHaveCount(2);

  await page.getByRole('button', { name: 'Select' }).click();
  await page.getByRole('button', { name: /^The Synthetic Voyage/ }).click();
  const bar = page.getByRole('region', { name: 'Selected books' });
  await bar.getByRole('button', { name: 'Remove from library' }).click();
  await bar.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('combobox', { name: 'Show' }).selectOption('Removed');
  await page.getByRole('button', { name: 'Select' }).click();
  await bar.getByRole('button', { name: 'Select all 1' }).click();

  const remove = bar.getByRole('button', { name: 'Delete from disk…' });
  // Firefox and WebKit only read the folder: they offer no deleting.
  if (!folder.remembersAccess) return expect(remove).toHaveCount(0);
  await remove.click();
  const dialog = page.getByRole('dialog', { name: 'Delete 1 book from the disk?' });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(bar.getByText('Deleted 1 book from the disk.')).toBeVisible();
  await expect(page.getByText('No removed books')).toBeVisible();
  expect(await folder.has('Sea/a.epub')).toBe(false);
  expect(await folder.has('b.epub')).toBe(true);

  await bar.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('combobox', { name: 'Show' }).selectOption('All books');
  await folder.rescan();
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('article')).toContainText('Outbound Links');
});

test('reports files that are not books', async ({ page }, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('notes.epub', Buffer.from('plain text, not a book'));
  await folder.put('scan.pdf', Buffer.from('%PDF-1.7 cut short'));
  await folder.choose();
  await expect(page.getByRole('status')).toContainText('2 couldn’t be read');
  await page.getByText('Files that couldn’t be read').click();
  await expect(page.getByText('notes.epub: not a ZIP archive')).toBeVisible();
  await expect(page.getByText(/scan\.pdf: not a readable PDF/)).toBeVisible();
});

test('refuses a file dropped on the window instead of navigating to it', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Choose your library folder')).toBeVisible({ timeout: 15_000 });
  // Synthetic events never navigate, so check that the default action was cancelled.
  const refused = await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['x'], 'stray.epub'));
    const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer });
    document.body.dispatchEvent(drop);
    return drop.defaultPrevented;
  });
  expect(refused).toBe(true);
});

test('library has no accessibility violations', async ({ page }, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await folder.put('voyage.epub', VOYAGE);
  await folder.choose();
  await expect(page.getByRole('article')).toHaveCount(1);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  // The details view, too: a book opens from its row.
  await page.getByRole('button', { name: 'Details view' }).click();
  await expect(page.getByTestId('book-list')).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(1);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole('button', { name: /The Synthetic Voyage/ }).click();
  await expect(page.locator('footer')).toContainText('Chapter One');
});
