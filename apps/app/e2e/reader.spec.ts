import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import type { Frame, Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { libraryFolder } from './libraryFolder.ts';

async function importAndOpen(page: Page, testInfo: TestInfo, file: string, title: string) {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put(file.split('/').pop()!, file);
  await folder.choose();
  await page.getByRole('button', { name: new RegExp(title) }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  return folder;
}

/** Book chapters render in blob: iframes inside closed shadow roots; find them via page.frames(). */
async function bookFrameWith(page: Page, text: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          const content = await frame
            .locator('body')
            .textContent({ timeout: 500 })
            .catch(() => '');
          if (content?.includes(text)) {
            found = frame;
            return true;
          }
        }
        return false;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return found!;
}

const footer = (page: Page) => page.locator('footer');

test('opens a book, pages forward, and reopens at the same place', async ({ page }, testInfo) => {
  const folder = await importAndOpen(
    page,
    testInfo,
    'core/synthetic-epub3.epub',
    'The Synthetic Voyage',
  );
  await bookFrameWith(page, 'Paragraph 1 of chapter one');
  await expect(page.getByTestId('reader-progress')).toBeVisible();
  await expect(footer(page)).toContainText('Chapter One');

  for (let i = 0; i < 15 && !(await footer(page).textContent())?.includes('Chapter Two'); i++) {
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.waitForTimeout(250);
  }
  await expect(footer(page)).toContainText('Chapter Two');
  const progress = await page.getByTestId('reader-progress').textContent();

  // Back in the library, the book shows progress.
  await page.getByRole('button', { name: 'Library' }).click();
  await expect(page.getByRole('progressbar')).toBeVisible();

  // Survives a full reload: the position comes from the database.
  await folder.save();
  // Firefox and WebKit can't save to the folder: a reload starts over (see the read-only test).
  if (!folder.remembersAccess) return;
  await page.reload();
  await page.getByRole('button', { name: /The Synthetic Voyage/ }).click();
  await bookFrameWith(page, 'chapter two');
  await expect(footer(page)).toContainText('Chapter Two');
  await expect(page.getByTestId('reader-progress')).toHaveText(progress!);

  // Closing and resizing must not throw (foliate-js patch 0001).
  await page.setViewportSize({ width: 700, height: 600 });
  await page.getByRole('button', { name: 'Library' }).click();
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
  await page.waitForTimeout(500);
});

test('arrow keys turn pages while the book itself has focus', async ({ page }, testInfo) => {
  await importAndOpen(page, testInfo, 'core/synthetic-epub3.epub', 'The Synthetic Voyage');
  const book = await bookFrameWith(page, 'Paragraph 1 of chapter one');
  const progress = page.getByTestId('reader-progress');
  await expect(progress).toBeVisible();
  const start = await progress.textContent();

  // Clicking the text moves focus into the book's iframe; keys then go there.
  await book.getByText('Paragraph 1 of chapter one').click();
  expect(await book.evaluate(() => document.hasFocus())).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect(progress).not.toHaveText(start!);

  // Chapter One may span several pages (fonts differ by platform); page on to Chapter Two.
  // foliate ignores turns while one is still settling, so each press is retried until it lands.
  await expect(async () => {
    await page.keyboard.press('ArrowRight');
    await expect(footer(page)).toContainText('Chapter Two', { timeout: 1000 });
  }).toPass({ timeout: 20_000 });

  // Each chapter has its own document: keys from a newly loaded one work too.
  const next = await bookFrameWith(page, 'Paragraph 1 of chapter two');
  await next.getByText('Paragraph 1 of chapter two').click();
  expect(await next.evaluate(() => document.hasFocus())).toBe(true);
  await expect(async () => {
    await page.keyboard.press('ArrowLeft');
    await expect(footer(page)).toContainText('Chapter One', { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  // That turn swapped the chapter's document under the focus; keys must still turn pages
  // (forward, since Chapter One may be a single page with nothing before it).
  const backInChapterOne = await progress.textContent();
  await expect(async () => {
    await page.keyboard.press('ArrowRight');
    await expect(progress).not.toHaveText(backInChapterOne!, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
});

test('navigates with the table of contents', async ({ page }, testInfo) => {
  await importAndOpen(page, testInfo, 'core/synthetic-epub3.epub', 'The Synthetic Voyage');
  await bookFrameWith(page, 'chapter one');
  await page.getByRole('button', { name: 'Contents' }).click();
  const toc = page.getByRole('navigation', { name: 'Table of contents' });
  await expect(toc.getByRole('button')).toHaveText(['Chapter One', 'Chapter Two']);
  await toc.getByRole('button', { name: 'Chapter Two' }).click();
  await expect(footer(page)).toContainText('Chapter Two');
  await bookFrameWith(page, 'Paragraph 1 of chapter two');
});

test('contents follow the reading theme, not the system theme', async ({ page }, testInfo) => {
  // System dark mode + the default light reading theme: dark-mode panel colours would
  // put the theme's dark text on a dark background.
  await page.emulateMedia({ colorScheme: 'dark' });
  await importAndOpen(page, testInfo, 'core/synthetic-epub3.epub', 'The Synthetic Voyage');
  await bookFrameWith(page, 'chapter one');
  await page.getByRole('button', { name: 'Contents' }).click();
  const toc = page.getByRole('navigation', { name: 'Table of contents' });
  const readerBg = await page
    .locator('[data-theme]')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect(toc).toHaveCSS('background-color', readerBg);
  await expect(toc.getByRole('button').first()).toHaveCSS('color', 'rgb(28, 25, 23)');
});

test('external links ask first and only web and mail links leave the book', async ({
  page,
  context,
}, testInfo) => {
  await context.route('https://example.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Errata</title>' }),
  );
  await importAndOpen(page, testInfo, 'hostile/external-links.epub', 'Outbound Links');
  const book = await bookFrameWith(page, 'Links out of the book');
  const dialog = page.getByRole('alertdialog');

  // Refused schemes and disguised hosts: nothing is offered and nothing opens.
  for (const id of ['file', 'userinfo', 'custom']) {
    await book.locator(`#${id}`).click();
  }
  await page.waitForTimeout(300);
  await expect(dialog).toBeHidden();
  expect(context.pages()).toHaveLength(1);

  await book.locator('#mail').click();
  await expect(dialog).toHaveAccessibleName('Write an email?');
  await expect(dialog).toContainText('author@example.com');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();

  await book.locator('#web').click();
  await expect(dialog).toHaveAccessibleName('Open this link in your browser?');
  await expect(dialog).toContainText('https://example.com/errata?ed=2');
  const popup = context.waitForEvent('page');
  await dialog.getByRole('button', { name: 'Open link' }).click();
  expect((await popup).url()).toBe('https://example.com/errata?ed=2');
  await expect(dialog).toBeHidden();
  // The reader is still there.
  await expect(page.getByRole('heading', { name: 'Outbound Links' })).toBeVisible();
});

test('book scripts and network requests are blocked', async ({ page, context }, testInfo) => {
  // Count only requests that get past the CSP and reach the network layer.
  // (Chromium still reports CSP-refused requests as `request` events.)
  const external: string[] = [];
  await context.route(/example\.invalid/, (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  const popups: string[] = [];
  context.on('page', (p) => popups.push(p.url()));

  await importAndOpen(page, testInfo, 'hostile/scripted-content.epub', 'Hostile Scripts');
  const frame = await bookFrameWith(page, 'Hostile Chapter');
  const appTitle = await page.title();
  expect(appTitle).not.toContain('PWNED');

  await frame.locator('#js-link').click();
  await frame.locator('#external-link').click();
  await page.waitForTimeout(1000);

  expect(await page.title()).toBe(appTitle);
  expect(await page.evaluate(() => localStorage.getItem('pwned'))).toBeNull();
  // The app page and every chapter frame. (The book's own <iframe> never loads: the CSP blocks it.)
  for (const f of page
    .frames()
    .filter((f) => f === page.mainFrame() || f.url().startsWith('blob:'))) {
    expect(
      await f.evaluate(() => (window as { __yugaPwned?: string }).__yugaPwned ?? null),
    ).toBeNull();
  }
  expect(await frame.locator('script').count()).toBe(0);
  expect(external).toEqual([]);
  expect(popups).toEqual([]);
});

test('reading settings apply to the book and persist', async ({ page }, testInfo) => {
  const folder = await importAndOpen(
    page,
    testInfo,
    'core/synthetic-epub3.epub',
    'The Synthetic Voyage',
  );
  let frame = await bookFrameWith(page, 'chapter one');
  const fontSize = () =>
    frame.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
  const background = () =>
    frame.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  const before = await fontSize();

  await page.getByRole('button', { name: 'Reading settings' }).click();
  const panel = page.getByRole('region', { name: 'Reading settings' });
  await panel.getByText('Dark', { exact: true }).click();
  await panel.getByRole('button', { name: 'Larger text' }).click();
  await panel.getByRole('button', { name: 'Larger text' }).click();
  await panel.getByText('Scroll', { exact: true }).click();

  await expect.poll(background).toBe('rgb(28, 25, 23)');
  await expect.poll(fontSize).toBeCloseTo(before * 1.2, 0);
  await expect(page.locator('[data-theme]')).toHaveAttribute('data-theme', 'dark');
  await expect(panel.getByRole('group', { name: 'Text size' })).toContainText('120%');

  const axe = await new AxeBuilder({ page }).include('[data-theme]').analyze();
  expect(axe.violations).toEqual([]);

  // Check a fresh load.
  await folder.save();
  // Firefox and WebKit can't save to the folder: a reload starts over (see the read-only test).
  if (!folder.remembersAccess) return;
  await page.reload();
  await page.getByRole('button', { name: /The Synthetic Voyage/ }).click();
  frame = await bookFrameWith(page, 'chapter one');
  await expect.poll(background).toBe('rgb(28, 25, 23)');
  await page.getByRole('button', { name: 'Reading settings' }).click();
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Scroll' })).toBeChecked();
});

test('highlights selected text, which stays drawn at its text after a reload', async ({
  page,
}, testInfo) => {
  const folder = await importAndOpen(
    page,
    testInfo,
    'core/synthetic-epub3.epub',
    'The Synthetic Voyage',
  );
  const book = await bookFrameWith(page, 'Paragraph 1 of chapter one');
  const paragraph = book.locator('p', { hasText: 'Paragraph 1 of chapter one' });

  // Select the paragraph's text, as dragging across it would.
  await paragraph.evaluate((p) => {
    const range = p.ownerDocument.createRange();
    range.selectNodeContents(p);
    const selection = p.ownerDocument.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    p.ownerDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  const toolbar = page.getByRole('toolbar', { name: 'Selected text' });
  await toolbar.getByRole('button', { name: 'Blue highlight' }).click();
  await expect(toolbar).toBeHidden();

  // A click on the text finds the highlight drawn over it.
  const tapHighlight = async () => {
    const frame = await bookFrameWith(page, 'Paragraph 1 of chapter one');
    await frame
      .locator('p', { hasText: 'Paragraph 1 of chapter one' })
      .click({ position: { x: 12, y: 6 } });
    return page.getByRole('toolbar', { name: 'Highlight' });
  };
  let highlight = await tapHighlight();
  await expect(highlight.getByRole('button', { name: 'Blue highlight' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // An underline too: both drawn at the passage, which a tap finds as one.
  await highlight.getByRole('button', { name: 'Underline' }).click();
  await expect(highlight).toBeHidden();
  const layered = async () => {
    const bar = await tapHighlight();
    for (const name of ['Blue highlight', 'Underline'])
      await expect(bar.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    await expect(bar.getByRole('button', { name: 'Yellow highlight' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    return bar;
  };
  await layered();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Notes' }).click();
  const panel = page.getByRole('region', { name: 'Notes and highlights' });
  await expect(panel.getByRole('button', { name: /^Paragraph 1 of chapter one/ })).toBeVisible();
  await page.keyboard.press('Escape');

  await folder.save();
  // Firefox and WebKit can't save to the folder: a reload starts over (see the read-only test).
  if (!folder.remembersAccess) return;
  await page.reload();
  await page.getByRole('button', { name: /The Synthetic Voyage/ }).click();
  highlight = await layered();
  await highlight.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Notes' }).click();
  await expect(page.getByText(/Nothing yet/)).toBeVisible();
});

test('searches the book and goes to a match', async ({ page }, testInfo) => {
  await importAndOpen(page, testInfo, 'core/synthetic-epub3.epub', 'The Synthetic Voyage');
  await bookFrameWith(page, 'chapter one');
  await page.keyboard.press('ControlOrMeta+f');
  const input = page.getByRole('searchbox', { name: 'Search this book' });
  await input.fill('Paragraph 2 of chapter two');
  await input.press('Enter');
  await expect(page.getByRole('status')).toHaveText('1 result');
  const results = page.getByRole('region', { name: 'Search' });
  await expect(results.getByRole('heading', { name: 'Chapter Two' })).toBeVisible();
  await results.getByRole('button', { name: /Paragraph 2 of chapter two/ }).click();
  await expect(input).toBeHidden();
  await expect(footer(page)).toContainText('Chapter Two');
  await bookFrameWith(page, 'Paragraph 2 of chapter two');
});

test('search reads chapters as they are shown, without their scripts', async ({
  page,
}, testInfo) => {
  await importAndOpen(page, testInfo, 'hostile/scripted-content.epub', 'Hostile Scripts');
  await bookFrameWith(page, 'Hostile Chapter');
  await page.getByRole('button', { name: 'Search in book' }).click();
  const input = page.getByRole('searchbox', { name: 'Search this book' });
  await input.fill('External site');
  await input.press('Enter');
  await expect(page.getByRole('status')).toHaveText('1 result');
  // Not the script's text: the displayed chapter has no scripts.
  await input.fill('localStorage');
  await input.press('Enter');
  await expect(page.getByRole('status')).toHaveText('No results for “localStorage”');
  expect(await page.title()).not.toContain('PWNED');
});

test('looks up and translates selected text online on the web', async ({
  page,
  context,
}, testInfo) => {
  // Never reach the real sites: only the address matters.
  await context.route(/wiktionary\.org|translate\.google\.com/, (route) =>
    route.fulfill({ body: 'stub', contentType: 'text/plain' }),
  );
  await importAndOpen(page, testInfo, 'core/synthetic-epub3.epub', 'The Synthetic Voyage');
  const book = await bookFrameWith(page, 'Paragraph 1 of chapter one');
  const selectWord = () =>
    book.locator('p', { hasText: 'Paragraph 1 of chapter one' }).evaluate((p) => {
      const text = p.firstChild!;
      const range = p.ownerDocument.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 'Paragraph'.length);
      const selection = p.ownerDocument.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      p.ownerDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
  const toolbar = page.getByRole('toolbar', { name: 'Selected text' });

  await selectWord();
  let popup = context.waitForEvent('page');
  await toolbar.getByRole('button', { name: 'Look up' }).click();
  const lookUp = new URL((await popup).url());
  expect(lookUp.hostname).toMatch(/^[a-z]{2,3}\.wiktionary\.org$/);
  expect(lookUp.searchParams.get('search')).toBe('Paragraph');
  await expect(toolbar).toBeHidden();

  await selectWord();
  popup = context.waitForEvent('page');
  await toolbar.getByRole('button', { name: 'Translate' }).click();
  const translate = new URL((await popup).url());
  expect(translate.hostname).toBe('translate.google.com');
  expect(translate.searchParams.get('text')).toBe('Paragraph');
});

test('reads aloud sentence by sentence, turning pages and chapters to follow', async ({
  page,
}, testInfo) => {
  // A voice that says each sentence at once, keeping what it said.
  await page.addInitScript(() => {
    type Utterance = { text: string; onend?: () => void; onerror?: (e: { error: string }) => void };
    const said: string[] = [];
    let speaking: Utterance | null = null;
    Object.assign(window, {
      __said: said,
      SpeechSynthesisUtterance: class {
        lang = '';
        rate = 1;
        voice = null;
        onend?: () => void;
        onerror?: (e: { error: string }) => void;
        constructor(public text: string) {}
      },
    });
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => [],
        speak(u: Utterance) {
          said.push(u.text);
          speaking = u;
          setTimeout(() => {
            if (speaking !== u) return;
            speaking = null;
            u.onend?.();
          }, 5);
        },
        cancel() {
          const u = speaking;
          speaking = null;
          u?.onerror?.({ error: 'canceled' });
        },
      },
    });
  });
  await importAndOpen(page, testInfo, 'core/synthetic-epub3.epub', 'The Synthetic Voyage');
  await bookFrameWith(page, 'Paragraph 1 of chapter one');
  const said = () => page.evaluate(() => (window as unknown as { __said: string[] }).__said);

  await page.getByRole('button', { name: 'Read aloud' }).click();
  await expect
    .poll(async () => (await said()).slice(0, 3))
    .toEqual([
      'Chapter One',
      'Paragraph 1 of chapter one.',
      'The ship sailed on through calm and synthetic seas.',
    ]);
  // On through the pages and into the next chapter, which it turns to.
  await expect
    .poll(async () => (await said()).includes('Paragraph 1 of chapter two.'), {
      timeout: 20_000,
    })
    .toBe(true);
  await expect(footer(page)).toContainText('Chapter Two');
  // To the end of the book, where it stops.
  await expect(page.getByRole('toolbar', { name: 'Read aloud' })).toBeHidden({ timeout: 20_000 });
  const all = await said();
  expect(all.filter((s) => s.startsWith('Paragraph'))).toHaveLength(40);
  expect(all.at(-2)).toBe('Paragraph 20 of chapter two.');
});

test('exports a book’s annotations, and every book’s, as downloads on the web', async ({
  page,
}, testInfo) => {
  await importAndOpen(page, testInfo, 'core/synthetic-epub3.epub', 'The Synthetic Voyage');
  const book = await bookFrameWith(page, 'Paragraph 1 of chapter one');
  await book.locator('p', { hasText: 'Paragraph 1 of chapter one' }).evaluate((p) => {
    const range = p.ownerDocument.createRange();
    range.selectNodeContents(p);
    const selection = p.ownerDocument.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    p.ownerDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  await page
    .getByRole('toolbar', { name: 'Selected text' })
    .getByRole('button', { name: 'Green highlight' })
    .click();

  await page.getByRole('button', { name: 'Notes' }).click();
  await page.getByRole('button', { name: 'Export' }).click();
  let download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export as Markdown…' }).click();
  const markdown = await download;
  // WebKit on Linux writes the spaces of a download's name as underscores.
  expect(markdown.suggestedFilename().replaceAll('_', ' ')).toBe(
    'The Synthetic Voyage - Ada Example.md',
  );
  const text = await readFile(await markdown.path(), 'utf8');
  expect(text).toContain('# The Synthetic Voyage');
  expect(text).toContain('> Paragraph 1 of chapter one.');
  expect(text).toContain('*Green*');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Library' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export all annotations as JSON…' }).click();
  const json = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  expect(json.books).toHaveLength(1);
  expect(json.books[0].annotations[0]).toMatchObject({ kind: 'highlight', styles: ['green'] });
  await expect(page.getByText('Exported 1 annotation from 1 book.')).toBeVisible();
});
