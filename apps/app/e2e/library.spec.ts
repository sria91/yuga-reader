import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixtures.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

const corpus = (name: string) =>
  fileURLToPath(new URL(`../../../packages/test-corpus/${name}`, import.meta.url));

test('library loads with empty state on web', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
  // First load starts the SQLite worker and WASM core; allow for a cold start under parallel load.
  await expect(page.getByText('Your library is empty')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/^web · web · core \d+\.\d+\.\d+$/)).toBeVisible();
});

test('imports an EPUB and keeps it after reload', async ({ page }) => {
  await page.goto('/');
  // First load starts the SQLite worker and WASM core; allow for a cold start under parallel load.
  await expect(page.getByText('Your library is empty')).toBeVisible({ timeout: 15_000 });

  await page.getByTestId('import-input').setInputFiles(corpus('core/synthetic-epub3.epub'));
  await expect(page.getByRole('status')).toHaveText('Imported 1 book.');
  const book = page.getByRole('article').filter({ hasText: 'The Synthetic Voyage' });
  await expect(book.getByText('Ada Example')).toBeVisible();
  // The book's 60x90 PNG cover is stored as a JPEG thumbnail (never upscaled).
  await expect(book.locator('img')).toHaveJSProperty('naturalWidth', 60);
  const coverType = await book
    .locator('img')
    .evaluate(async (img: HTMLImageElement) => (await (await fetch(img.src)).blob()).type);
  expect(coverType).toBe('image/jpeg');

  await page.getByTestId('import-input').setInputFiles(corpus('core/synthetic-epub3.epub'));
  await expect(page.getByRole('status')).toHaveText('1 already in your library.');

  await page.reload();
  await expect(page.getByRole('button', { name: /The Synthetic Voyage/ })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(1);
});

/** Drags `file` from outside the window and drops it on `selector`, as the OS would. */
async function dropFile(page: Page, selector: string, file: string, name: string) {
  const bytes = [...readFileSync(file)];
  const data = await page.evaluateHandle(
    ({ bytes, name }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], name, { type: 'application/epub+zip' }));
      return dt;
    },
    { bytes, name },
  );
  for (const type of ['dragenter', 'dragover']) {
    await page.dispatchEvent(selector, type, { dataTransfer: data });
  }
  return async () => page.dispatchEvent(selector, 'drop', { dataTransfer: data });
}

test('imports a book dropped onto the library', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Your library is empty')).toBeVisible({ timeout: 15_000 });

  const drop = await dropFile(page, 'main', corpus('core/synthetic-epub3.epub'), 'voyage.epub');
  await expect(page.getByTestId('drop-overlay')).toHaveText('Drop books to import');
  await drop();
  await expect(page.getByTestId('drop-overlay')).toBeHidden();
  await expect(page.getByRole('status')).toHaveText('Imported 1 book.');
  await expect(page.getByRole('button', { name: /The Synthetic Voyage/ })).toBeVisible();

  // A file dropped on the reader is refused (default action cancelled) instead of
  // navigating the webview to it. Synthetic events never navigate, so check the flag.
  await page.getByRole('button', { name: /The Synthetic Voyage/ }).click();
  await expect(page.getByRole('heading', { name: 'The Synthetic Voyage' })).toBeVisible();
  const refused = await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['x'], 'stray.epub'));
    const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer });
    document.body.dispatchEvent(drop);
    return drop.defaultPrevented;
  });
  expect(refused).toBe(true);
});

test('reports a file that is not an EPUB', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('import-input').setInputFiles({
    name: 'notes.epub',
    mimeType: 'application/epub+zip',
    buffer: Buffer.from('%PDF-1.7 not a book'),
  });
  await expect(page.getByRole('status')).toContainText('1 could not be read');
  await expect(page.getByText('notes.epub: not a ZIP archive')).toBeVisible();
});

test('library has no accessibility violations', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
