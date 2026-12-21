import { test as base } from '@playwright/test';

/**
 * Playwright's default WebKit contexts are ephemeral, like a private window,
 * and WebKit refuses OPFS there. Run WebKit tests in a fresh persistent
 * profile instead, which behaves like normal Safari.
 */
export const test = base.extend({
  context: async ({ browserName, context, playwright }, use, testInfo) => {
    if (browserName !== 'webkit') return use(context);
    const { baseURL, viewport } = testInfo.project.use;
    const persistent = await playwright.webkit.launchPersistentContext(
      testInfo.outputPath('profile'),
      {
        ...(baseURL && { baseURL }),
        ...(viewport !== undefined && { viewport }),
      },
    );
    await use(persistent);
    await persistent.close();
  },
  page: async ({ context }, use) => {
    await use(context.pages()[0] ?? (await context.newPage()));
  },
});

export { expect } from '@playwright/test';
