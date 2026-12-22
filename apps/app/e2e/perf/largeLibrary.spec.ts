/**
 * Performance check for a large library folder (docs/DEVELOPMENT_PLAN.md §6.8).
 * Not part of the normal E2E run: it needs a generated folder.
 *
 *   python3 packages/test-corpus/scripts/make_large_library.py /tmp/Books-5000 5000
 *   YUGA_PERF_LIBRARY=/tmp/Books-5000 pnpm --filter @yuga/app test:perf
 *
 * Chromium only: it copies the folder into the origin's private file system
 * and hands that to the stubbed `showDirectoryPicker`, as libraryFolder.ts does.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures.ts';

const root = process.env.YUGA_PERF_LIBRARY;

function listEpubs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? listEpubs(join(dir, e.name))
      : e.name.endsWith('.epub')
        ? [relative(root!, join(dir, e.name))]
        : [],
  );
}

/** Copies the folder into OPFS "Books", fetching files through a routed URL. */
async function fillOpfs(page: Page, paths: string[]) {
  await page.route('**/__library/**', (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname.slice(11));
    return route.fulfill({ body: readFileSync(join(root!, path)) });
  });
  await page.evaluate(async (paths) => {
    const books = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle('Books', { create: true });
    const dirs = new Map<string, FileSystemDirectoryHandle>();
    async function dirOf(parts: string[]) {
      let dir = books;
      for (let i = 0; i < parts.length; i++) {
        const key = parts.slice(0, i + 1).join('/');
        let next = dirs.get(key);
        if (!next) {
          next = await dir.getDirectoryHandle(parts[i]!, { create: true });
          dirs.set(key, next);
        }
        dir = next;
      }
      return dir;
    }
    let next = 0;
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        while (next < paths.length) {
          const path = paths[next++]!;
          const parts = path.split('/');
          const bytes = await (
            await fetch(`/__library/${parts.map(encodeURIComponent).join('/')}`)
          ).arrayBuffer();
          const dir = await dirOf(parts.slice(0, -1));
          const w = await (
            await dir.getFileHandle(parts.at(-1)!, { create: true })
          ).createWritable();
          await w.write(bytes);
          await w.close();
        }
      }),
    );
  }, paths);
}

/** Scrolls the page to the bottom in steps, returning frame times (ms). */
function scrollFrames(page: Page) {
  return page.evaluate(async () => {
    const frames: number[] = [];
    let last = performance.now();
    const step = Math.max(200, document.documentElement.scrollHeight / 300);
    while (window.scrollY + window.innerHeight < document.documentElement.scrollHeight - 2) {
      window.scrollBy(0, step);
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    return frames;
  });
}

const percentile = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0;

test.skip(!root, 'set YUGA_PERF_LIBRARY to a generated library folder');

test('a large library scans, searches and scrolls within budget', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'uses the File System Access stub');
  test.setTimeout(30 * 60_000);
  const report: Record<string, string | number> = {};
  const log = (key: string, value: string | number) => {
    report[key] = value;
    console.log(`${key}: ${value}`);
  };

  await page.addInitScript(() => {
    (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('Books', { create: true });
  });
  await page.goto('/');
  await expect(page.getByText('Choose your library folder')).toBeVisible({ timeout: 30_000 });

  const paths = listEpubs(root!);
  const t0 = Date.now();
  await fillOpfs(page, paths);
  log('copy into OPFS (s)', ((Date.now() - t0) / 1000).toFixed(1));

  // Main-thread tasks over 50 ms: what makes the app feel stuck while it scans.
  await page.evaluate(() => {
    const w = window as unknown as { longTasks: number[] };
    w.longTasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.longTasks.push(e.duration);
    }).observe({ type: 'longtask', buffered: false });
  });

  const status = page.getByRole('status');
  let start = Date.now();
  await page.getByRole('button', { name: 'Choose folder' }).click();
  // The library stays usable during the first scan: search what has arrived so far.
  await expect(page.getByTestId('book-count')).toBeVisible({ timeout: 60_000 });
  const shown = await page.getByTestId('book-count').textContent();
  const searchStart = performance.now();
  await page.getByRole('searchbox').fill('zz-no-match');
  await expect(page.getByTestId('book-count')).not.toHaveText(shown!, { timeout: 30_000 });
  const duringScan = performance.now() - searchStart;
  log('search during first scan (ms)', duringScan.toFixed(0));
  await page.getByRole('searchbox').fill('');

  await expect(status).toContainText('added', { timeout: 30 * 60_000 });
  const scanS = (Date.now() - start) / 1000;
  log('first scan (s)', scanS.toFixed(1));
  log('first scan (books/s)', (paths.length / scanS).toFixed(1));
  log('scan summary', (await status.textContent()) ?? '');
  const longTasks = await page.evaluate(
    () => (window as unknown as { longTasks: number[] }).longTasks,
  );
  log('long tasks during first scan', longTasks.length);
  const longest = Math.max(0, ...longTasks);
  log('longest task during first scan (ms)', longest.toFixed(0));
  await expect(page.getByTestId('book-count')).toHaveText(`${paths.length.toLocaleString()} books`);

  start = Date.now();
  await page.getByRole('button', { name: 'Rescan' }).click();
  await expect(status).toHaveText('Library is up to date.', { timeout: 5 * 60_000 });
  log('rescan, nothing changed (s)', ((Date.now() - start) / 1000).toFixed(2));

  log('articles in the DOM', await page.getByRole('article').count());

  const searches: number[] = [];
  for (const word of ['kestrel', 'ab', 'winter cycle', 'zz-no-match', '']) {
    const before = await page.getByTestId('book-count').textContent();
    start = performance.now();
    await page.getByRole('searchbox').fill(word);
    await expect(page.getByTestId('book-count')).not.toHaveText(before!, { timeout: 30_000 });
    searches.push(performance.now() - start);
  }
  log('search to results shown (ms, each)', searches.map((ms) => ms.toFixed(0)).join(', '));

  const frames = await scrollFrames(page);
  log('scroll frames', frames.length);
  log('scroll frame p50 (ms)', percentile(frames, 0.5).toFixed(1));
  log('scroll frame p95 (ms)', percentile(frames, 0.95).toFixed(1));
  log('scroll frames over 50 ms', frames.filter((f) => f > 50).length);

  start = Date.now();
  await page.reload();
  await expect(page.getByRole('article').first()).toBeVisible({ timeout: 60_000 });
  const coldStart = Date.now() - start;
  log('reload to first book shown (s)', (coldStart / 1000).toFixed(2));
  await expect(status).toHaveText('Library is up to date.', { timeout: 5 * 60_000 });
  log('reload to start-up scan done (s)', ((Date.now() - start) / 1000).toFixed(2));

  await testInfo.attach('report.json', {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json',
  });

  // Budgets (§6.8). Soft, so one miss still reports every measure.
  expect.soft(paths.length / scanS, 'scan throughput, books/s').toBeGreaterThanOrEqual(20);
  expect.soft(longest, 'longest main-thread task while scanning, ms').toBeLessThan(200);
  expect.soft(duringScan, 'search while scanning, ms').toBeLessThan(500);
  expect.soft(Math.max(...searches), 'slowest search to results shown, ms').toBeLessThan(100);
  expect.soft(percentile(frames, 0.95), 'scroll frame p95, ms').toBeLessThan(20);
  // A rare hitch (a garbage collection) is allowed; p95 above is the steady cost.
  expect
    .soft(frames.filter((f) => f > 50).length, 'scroll frames over 50 ms')
    .toBeLessThanOrEqual(Math.floor(frames.length / 100));
  expect.soft(coldStart, 'reload to first book shown, ms').toBeLessThan(1500);
});
