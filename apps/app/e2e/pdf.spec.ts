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

/** PDF pages render in blob: iframes; their text is in each page's text layer. */
async function pageFrameWith(page: Page, text: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          const content = await frame
            .locator('.textLayer')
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
const ATLAS = 'core/synthetic.pdf';

test('an EPUB and a PDF are two books, the PDF marked and with page 1 as its cover', async ({
  page,
}, testInfo) => {
  const folder = await libraryFolder(page, testInfo);
  await folder.open();
  await folder.put('voyage.epub', 'core/synthetic-epub3.epub');
  await folder.put('atlas.pdf', ATLAS);
  await folder.choose();
  const atlas = page.getByRole('button', { name: /The Synthetic Atlas/ });
  await expect(atlas).toBeVisible();
  await expect(page.getByRole('button', { name: /The Synthetic Voyage/ })).toBeVisible();
  await expect(atlas.getByText('PDF', { exact: true })).toBeVisible();
  // Drawn from page 1 after the scan.
  await expect(atlas.locator('img')).toBeVisible({ timeout: 15_000 });
});

test('pages through a PDF by page number, and reopens at the same page', async ({
  page,
}, testInfo) => {
  const folder = await importAndOpen(page, testInfo, ATLAS, 'The Synthetic Atlas');
  await pageFrameWith(page, 'Chapter One');
  await expect(footer(page)).toContainText('Page i (1 of 3)');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(footer(page)).toContainText('Page 1 (2 of 3)');
  await pageFrameWith(page, 'A storm scatters the maps');

  // Pages go by the numbers printed on them: page "2" is the third.
  await page.getByRole('button', { name: /go to page/ }).click();
  const asked = page.getByRole('textbox', { name: 'Go to page' });
  await expect(asked).toHaveValue('1');
  await asked.fill('2');
  await asked.press('Enter');
  await expect(footer(page)).toContainText('Page 2 (3 of 3)');
  await page.getByRole('button', { name: /go to page/ }).click();
  await asked.fill('I');
  await asked.press('Enter');
  await expect(footer(page)).toContainText('Page i (1 of 3)');
  await page.getByRole('button', { name: /go to page/ }).click();
  await asked.fill('xiv');
  await asked.press('Enter');
  await expect(page.getByText('There is no page “xiv” in this book.')).toBeVisible();
  await asked.fill('2');
  await asked.press('Enter');
  await pageFrameWith(page, 'hidden compass');
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(footer(page)).toContainText('Page 1 (2 of 3)');

  await folder.save();
  // Firefox and WebKit can't save to the folder: a reload starts over.
  if (!folder.remembersAccess) return;
  await page.reload();
  await page.getByRole('button', { name: /The Synthetic Atlas/ }).click();
  await expect(footer(page)).toContainText('Page 1 (2 of 3)');
  await pageFrameWith(page, 'A storm scatters the maps');
});

test('goes to a page from the outline and from a link on a page', async ({ page }, testInfo) => {
  await importAndOpen(page, testInfo, ATLAS, 'The Synthetic Atlas');
  const first = await pageFrameWith(page, 'Chapter One');
  await first.locator('.annotationLayer a').first().click();
  await expect(footer(page)).toContainText('Page 2 (3 of 3)');

  await page.getByRole('button', { name: 'Contents' }).click();
  const toc = page.getByRole('navigation', { name: 'Table of contents' });
  await expect(toc.getByRole('button')).toHaveText(['Chapter One', 'Chapter Two', 'Chapter Three']);
  await toc.getByRole('button', { name: 'Chapter Two' }).click();
  await expect(footer(page)).toContainText('Page 1 (2 of 3)');
});

test('highlights a PDF’s text, drawn again after a reload', async ({ page }, testInfo) => {
  const folder = await importAndOpen(page, testInfo, ATLAS, 'The Synthetic Atlas');
  const line = 'The atlas begins at a lighthouse on a grey shore.';
  const frame = await pageFrameWith(page, line);
  await frame.locator('.textLayer span', { hasText: line }).evaluate((span) => {
    const range = span.ownerDocument.createRange();
    range.selectNodeContents(span);
    const selection = span.ownerDocument.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    span.ownerDocument.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  const toolbar = page.getByRole('toolbar', { name: 'Selected text' });
  await toolbar.getByRole('button', { name: 'Yellow highlight' }).click();
  await expect(toolbar).toBeHidden();

  const drawn = async () => {
    await page.getByRole('button', { name: 'Notes' }).click();
    const panel = page.getByRole('region', { name: 'Notes and highlights' });
    await expect(panel.getByRole('button', { name: new RegExp(`^${line}`) })).toBeVisible();
    await page.keyboard.press('Escape');
    // A click on the text finds the highlight drawn over it.
    const shown = await pageFrameWith(page, line);
    await shown.locator('.textLayer span', { hasText: line }).click({ position: { x: 20, y: 4 } });
    const bar = page.getByRole('toolbar', { name: 'Highlight' });
    await expect(bar.getByRole('button', { name: 'Yellow highlight' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.keyboard.press('Escape');
  };
  await drawn();

  await folder.save();
  if (!folder.remembersAccess) return;
  await page.reload();
  await page.getByRole('button', { name: /The Synthetic Atlas/ }).click();
  await drawn();
});

test('searches a PDF’s text and goes to its page', async ({ page }, testInfo) => {
  await importAndOpen(page, testInfo, ATLAS, 'The Synthetic Atlas');
  await pageFrameWith(page, 'Chapter One');
  await page.keyboard.press('ControlOrMeta+f');
  const input = page.getByRole('searchbox', { name: 'Search this book' });
  await input.fill('hidden compass');
  await input.press('Enter');
  await expect(page.getByRole('status')).toHaveText('1 result');
  const results = page.getByRole('region', { name: 'Search' });
  await results.getByRole('button', { name: /hidden compass/ }).click();
  await expect(footer(page)).toContainText('Page 2 (3 of 3)');
});

test('zooms a PDF and darkens its pages on request', async ({ page }, testInfo) => {
  await importAndOpen(page, testInfo, ATLAS, 'The Synthetic Atlas');
  const frame = await pageFrameWith(page, 'Chapter One');
  const width = () => frame.evaluate(() => document.querySelector('canvas')!.clientWidth);
  const fitted = await width();

  await page.getByRole('button', { name: 'Reading settings' }).click();
  const settings = page.getByRole('region', { name: 'Reading settings' });
  // A page has no text to restyle.
  await expect(settings.getByText('Text size')).toBeHidden();
  await settings.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(width).toBeGreaterThan(fitted);
  await settings.getByText('Fit page').click();
  await expect.poll(width).toBe(fitted);

  // Dark: pages stay as printed until asked.
  await settings.getByText('Dark').click();
  // The page's corner as shown on screen, filters and all.
  const corner = async () => {
    const png = (await frame.locator('#canvas').screenshot()).toString('base64');
    return page.evaluate(async (data) => {
      const image = await createImageBitmap(
        await (await fetch(`data:image/png;base64,${data}`)).blob(),
      );
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(4, 4, 1, 1).data.slice(0, 3)];
    }, png);
  };
  // (The panel's backdrop dims the page: closed to look.)
  await page.keyboard.press('Escape');
  await expect.poll(corner).toEqual([255, 255, 255]);
  await page.getByRole('button', { name: 'Reading settings' }).click();
  await settings.getByRole('checkbox', { name: /Darken pages/ }).check();
  await page.keyboard.press('Escape');
  await expect.poll(corner).toEqual([0x1c, 0x19, 0x17]);
});

test('a scanned PDF opens, saying it has no text', async ({ page }, testInfo) => {
  await importAndOpen(page, testInfo, 'hostile/scanned.pdf', 'A Scanned Page');
  await expect(page.getByText('This PDF has no text to search or read aloud.')).toBeVisible();
  await expect(footer(page)).toContainText('Page 1 of 1');
});

test('a PDF’s JavaScript never runs', async ({ page }, testInfo) => {
  // Its open action would show an alert and print.
  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await page.addInitScript(() => {
    window.print = () => {
      (window as { __yugaPwned?: string }).__yugaPwned = 'print';
    };
  });
  await importAndOpen(page, testInfo, 'hostile/javascript.pdf', 'Hostile PDF Script');
  await expect(footer(page)).toContainText('Page 1 of 1');
  await page.waitForTimeout(500);
  for (const f of page
    .frames()
    .filter((f) => f === page.mainFrame() || f.url().startsWith('blob:'))) {
    expect(
      await f.evaluate(() => (window as { __yugaPwned?: string }).__yugaPwned ?? null),
    ).toBeNull();
  }
  expect(dialogs).toEqual([]);
});
