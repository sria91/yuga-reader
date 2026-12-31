import { crc32, deflateSync } from 'node:zlib';
import { expect, test } from './fixtures.ts';
import { libraryFolder } from './libraryFolder.ts';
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

/** Covers of every shape, fitted whole into their slot in both layouts, never cropped or overflowing. */
for (const [w, h] of [
  [30, 200],
  [200, 30],
  [20, 30],
] as const) {
  test(`fits a ${w}×${h} cover into its slot`, async ({ page }, testInfo) => {
    const folder = await libraryFolder(page, testInfo);
    await folder.open();
    await folder.put('voyage.epub', 'core/synthetic-epub3.epub');
    await folder.choose();
    const card = page.getByRole('article').first();
    await card.hover();
    await card.getByRole('button', { name: 'Edit details' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit book details' });
    await dialog
      .getByLabel('Change cover…')
      .setInputFiles({ name: 'c.png', mimeType: 'image/png', buffer: png(w, h) });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    for (const layout of ['Thumbnail view', 'Details view']) {
      await page.getByRole('button', { name: layout }).click();
      const img = page.getByRole('article').first().locator('img');
      await expect(img).toBeVisible();
      await expect
        .poll(() =>
          img.evaluate((el: HTMLImageElement) => {
            const slot = el.parentElement!.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            const ratio = slot.width / slot.height;
            return {
              // A 2:3 slot, however tall the cover.
              slot: Math.abs(ratio - 2 / 3) < 0.02,
              inside: r.width <= slot.width + 1 && r.height <= slot.height + 1,
              // Fills one side: scaled up or down to fit.
              fills: Math.abs(r.width - slot.width) < 1.5 || Math.abs(r.height - slot.height) < 1.5,
              shape: Math.abs(r.width / r.height - el.naturalWidth / el.naturalHeight) < 0.1,
            };
          }),
        )
        .toEqual({ slot: true, inside: true, fills: true, shape: true });
    }
  });
}
