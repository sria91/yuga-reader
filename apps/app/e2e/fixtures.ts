import path from 'node:path';
import { test as base, expect } from '@playwright/test';

/**
 * Isolation for storage-heavy tests:
 *
 * - Each test run gets its own origin (`<test-id>-<random>.localhost`), so OPFS
 *   and every other per-origin store start empty. WebKit keeps OPFS outside the
 *   profile and across runs, so neither a fresh profile nor a stable per-test
 *   origin is enough.
 * - Playwright's default WebKit contexts are ephemeral, like a private window,
 *   and WebKit refuses OPFS there. WebKit tests run in a persistent profile.
 *   Its folder is named by test id, not title: WebKit on Linux won't start
 *   with a profile path that isn't ASCII, such as a title with "’".
 */
export const test = base.extend({
  baseURL: async ({ baseURL }, use, testInfo) => {
    const url = new URL(baseURL ?? 'http://localhost:4173');
    const nonce = Math.random().toString(36).slice(2, 8);
    const id =
      `${testInfo.testId}-${testInfo.project.name}-${testInfo.repeatEachIndex}-${testInfo.retry}-${nonce}`
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '-');
    url.hostname = `${id}.${url.hostname}`;
    await use(url.origin);
  },
  context: async ({ browserName, context, playwright, baseURL }, use, testInfo) => {
    if (browserName !== 'webkit') return use(context);
    const { viewport } = testInfo.project.use;
    const persistent = await playwright.webkit.launchPersistentContext(
      path.join(
        testInfo.project.outputDir,
        'webkit-profiles',
        `${testInfo.testId}-${testInfo.repeatEachIndex}-${testInfo.retry}`,
      ),
      {
        ...(baseURL && { baseURL }),
        ...(viewport !== undefined && { viewport }),
      },
    );
    await use(persistent);
    await persistent.close();
  },
  page: async ({ context }, use) => {
    const page = context.pages()[0] ?? (await context.newPage());
    // Any uncaught error in the app or the reader fails the test.
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
});

export { expect };
