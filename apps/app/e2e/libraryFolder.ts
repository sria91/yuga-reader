import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, TestInfo } from '@playwright/test';
import { expect } from './fixtures.ts';

export const corpus = (name: string) =>
  fileURLToPath(new URL(`../../../packages/test-corpus/${name}`, import.meta.url));

/** A file for the library folder: a corpus book by name, or raw bytes. */
export type FolderFile = string | Buffer;

const bytesOf = (file: FolderFile) =>
  typeof file === 'string' ? readFileSync(corpus(file)) : file;

/**
 * A library folder named "Books", reached the way each browser allows:
 *
 * - Chromium has `showDirectoryPicker`. Playwright cannot drive the native
 *   picker, so it is stubbed to hand back a folder in the origin's private
 *   file system, which the test fills. Everything after the picker is real.
 * - Firefox and WebKit use `<input webkitdirectory>`: the test fills a real
 *   folder on disk and gives it to the file chooser.
 */
export async function libraryFolder(page: Page, testInfo: TestInfo) {
  const handles = testInfo.project.name === 'chromium';
  const disk = testInfo.outputPath('Books');
  rmSync(disk, { recursive: true, force: true });
  mkdirSync(disk, { recursive: true });

  if (handles) {
    await page.addInitScript(() => {
      (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle('Books', { create: true });
    });
  }

  /** Clicks `button`, answering the folder picker if this browser opens one. */
  async function withPicker(click: () => Promise<void>) {
    if (handles) return click();
    const chooser = page.waitForEvent('filechooser');
    await click();
    await (await chooser).setFiles(disk);
  }

  return {
    /** The browser's folder lives in OPFS, so the page must be on the app's origin. */
    async open() {
      await page.goto('/');
      // First load starts the SQLite worker and WASM core; allow for a cold start under parallel load.
      await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible({ timeout: 15_000 });
      await expect(
        page
          .getByText(/Choose your library folder|No books found|Choose “Books” again/)
          .or(page.getByRole('article').first()),
      ).toBeVisible({ timeout: 15_000 });
    },

    async put(path: string, file: FolderFile) {
      const bytes = bytesOf(file);
      if (!handles) {
        mkdirSync(dirname(join(disk, path)), { recursive: true });
        return writeFileSync(join(disk, path), bytes);
      }
      await page.evaluate(
        async ({ path, data }) => {
          let dir = await (
            await navigator.storage.getDirectory()
          ).getDirectoryHandle('Books', {
            create: true,
          });
          const parts = path.split('/');
          for (const part of parts.slice(0, -1))
            dir = await dir.getDirectoryHandle(part, { create: true });
          const writable = await (
            await dir.getFileHandle(parts.at(-1)!, { create: true })
          ).createWritable();
          await writable.write(new Uint8Array(data));
          await writable.close();
        },
        { path, data: [...bytes] },
      );
    },

    async remove(path: string) {
      if (!handles) return rmSync(join(disk, path));
      await page.evaluate(async (path) => {
        let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Books');
        const parts = path.split('/');
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
        await dir.removeEntry(parts.at(-1)!);
      }, path);
    },

    /** Whether the folder holds a file at `path`. */
    async has(path: string): Promise<boolean> {
      if (!handles) return existsSync(join(disk, path));
      return page.evaluate(async (path) => {
        try {
          let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Books');
          const parts = path.split('/');
          for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
          await dir.getFileHandle(parts.at(-1)!);
          return true;
        } catch {
          return false;
        }
      }, path);
    },

    /** From the empty library: choose the folder and wait for the scan of it. */
    async choose() {
      await withPicker(() => page.getByRole('button', { name: 'Choose folder' }).click());
      await expect(page.getByRole('status')).not.toHaveText(/Scanning/);
      await expect(page.getByRole('button', { name: 'Rescan' })).toBeEnabled();
    },

    async rescan() {
      await withPicker(() => page.getByRole('button', { name: 'Rescan' }).click());
      await expect(page.getByRole('button', { name: 'Rescan' })).toBeEnabled();
    },

    /**
     * Saves the library to the folder now, as Sync now does, so a reload finds
     * it there (ADR-0013). Firefox and WebKit can't write the folder.
     */
    async save() {
      if (!handles) return;
      if (await page.getByTestId('reader-progress').isVisible())
        await page.getByRole('button', { name: 'Library' }).click();
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: 'Sync now' }).click();
      await expect(page.getByText(/^Synced/)).toBeVisible({ timeout: 15_000 });
    },

    /** After a reload: Firefox and WebKit must be given the folder again. */
    async regainAccess() {
      if (handles) return;
      await withPicker(() => page.getByRole('button', { name: 'Allow access' }).click());
    },

    remembersAccess: handles,
  };
}
