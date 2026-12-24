// Draws Yuga Reader's icon and writes it for every platform.
//
//   pnpm icons
//
// The mark is a "Y": an open book seen end-on forms the V, its bookmark ribbon
// the stem, and a sun rises in the V (a yuga is an age). This file is the one
// source of truth: every icon in src-tauri/icons, the Android and iOS projects
// and public/ is generated from it, so edit here and rerun.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const icons = join(app, 'src-tauri', 'icons');
const work = mkdtempSync(join(tmpdir(), 'yuga-icon-'));

const COLORS = {
  tileTop: '#292524', // stone-800
  tile: '#1c1917', // stone-900, the app's theme colour
  page: '#fafaf9',
  pageShade: '#e7e5e4',
  pageLine: '#a8a29e',
  sunLight: '#fcd34d',
  sun: '#f59e0b',
  ribbon: '#d97706',
};

const defs = `<defs>
  <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${COLORS.tileTop}"/><stop offset="1" stop-color="${COLORS.tile}"/>
  </linearGradient>
  <radialGradient id="sun" cx="0.5" cy="0.4" r="0.6">
    <stop offset="0" stop-color="${COLORS.sunLight}"/><stop offset="1" stop-color="${COLORS.sun}"/>
  </radialGradient>
  <filter id="blur" x="-10%" y="-10%" width="120%" height="120%">
    <feGaussianBlur stdDeviation="14"/>
  </filter>
</defs>`;

// On a 1024 grid, centred on (512, 512), about 570 units across.
const ribbon = 'M484 576 H540 V822 L512 792 L484 822 Z';
const sun = { cx: 512, cy: 330, r: 100 };
const leftPages = 'M512 616 C452 496 352 396 226 348 L282 252 C392 294 476 386 512 496 Z';
const rightPages = 'M512 616 C572 496 672 396 798 348 L742 252 C632 294 548 386 512 496 Z';
const pageLines = [
  'M512 576 C460 476 372 394 244 318',
  'M512 538 C468 446 384 362 262 286',
  'M512 576 C564 476 652 394 780 318',
  'M512 538 C556 446 640 362 762 286',
];

const shapes = `<path d="${ribbon}" fill="${COLORS.ribbon}"/>
  <circle cx="${sun.cx}" cy="${sun.cy}" r="${sun.r}" fill="url(#sun)"/>
  <path d="${leftPages}" fill="${COLORS.page}"/>
  <path d="${rightPages}" fill="${COLORS.pageShade}"/>`;

const mark = `<g>
  ${shapes}
  <g fill="none" stroke="${COLORS.pageLine}" stroke-width="7" stroke-linecap="round">
    ${pageLines.map((d) => `<path d="${d}"/>`).join('')}
  </g>
</g>`;

/** The mark for a browser tab, 16 to 32 pixels: as large as the tile allows,
 * and without the page lines, which are lost at that size. Its centre, (512,
 * 537), moves to the tile's. */
const tabMark = `<g transform="translate(512 512) scale(1.55) translate(-512 -537)">${shapes}</g>`;

/** The mark in one colour, for Android's themed icons: the pages are cut away
 * from the sun so the two stay apart. */
const monochromeMark = `<mask id="cut"><rect width="1024" height="1024" fill="#fff"/>
  <g fill="#000" stroke="#000" stroke-width="28" stroke-linejoin="round">
    <path d="${leftPages}"/><path d="${rightPages}"/></g></mask>
<g fill="#fff">
  <path d="${ribbon}"/>
  <circle cx="${sun.cx}" cy="${sun.cy}" r="${sun.r}" mask="url(#cut)"/>
  <path d="${leftPages}"/><path d="${rightPages}"/>
</g>`;

const svg = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">\n${defs}\n${body}\n</svg>\n`;
const scaled = (factor, body) =>
  `<g transform="translate(512 512) scale(${factor}) translate(-512 -512)">${body}</g>`;

const VARIANTS = {
  // Full-bleed square: iOS, Android and Windows round or mask it themselves.
  square: svg(`<rect width="1024" height="1024" fill="url(#tile)"/>\n${mark}`),
  // macOS draws the icon as given, so it follows Apple's grid: an 824 tile
  // with a shadow, inside the 1024 canvas.
  macos: svg(
    `<rect x="100" y="112" width="824" height="824" rx="185" fill="#000" opacity="0.3" filter="url(#blur)"/>
<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#tile)"/>\n${scaled(824 / 1024, mark)}`,
  ),
  // The installed web app's icon: a rounded tile, edge to edge.
  rounded: svg(`<rect width="1024" height="1024" rx="230" fill="url(#tile)"/>\n${mark}`),
  // The browser tab's icon, the mark filling the tile.
  tab: svg(`<rect width="1024" height="1024" rx="200" fill="url(#tile)"/>\n${tabMark}`),
  // Android adaptive layers. Launchers show at least the centre circle, 61%
  // across, so the mark is shrunk until its page tips sit inside it.
  androidForeground: svg(scaled(0.9, mark)),
  androidBackground: svg('<rect width="1024" height="1024" fill="url(#tile)"/>'),
  androidMonochrome: svg(scaled(0.9, monochromeMark)),
};

for (const [name, content] of Object.entries(VARIANTS)) {
  writeFileSync(join(work, `${name}.svg`), content);
}
writeFileSync(
  join(work, 'manifest.json'),
  JSON.stringify({
    default: 'square.svg',
    bg_color: COLORS.tile,
    android_fg: 'androidForeground.svg',
    android_bg: 'androidBackground.svg',
    android_fg_scale: 100,
    android_monochrome: 'androidMonochrome.svg',
  }),
);

const tauri = (...args) =>
  execFileSync('pnpm', ['tauri', 'icon', ...args], { cwd: app, stdio: 'inherit' });

// Everything from the square, written into src-tauri/icons and the mobile projects.
tauri(join(work, 'manifest.json'));

// The App Store refuses iOS icons with an alpha channel, even an opaque one.
const appIcons = join(app, 'src-tauri', 'gen', 'apple', 'Assets.xcassets', 'AppIcon.appiconset');
for (const file of readdirSync(appIcons).filter((f) => f.endsWith('.png'))) {
  writeFileSync(join(appIcons, file), withoutAlpha(readFileSync(join(appIcons, file))));
}

// Desktop icons from the rounded macOS tile instead: the .icns, and the PNGs
// Linux and the window use.
const desktop = join(work, 'desktop');
tauri(join(work, 'macos.svg'), '-o', desktop);
for (const file of [
  'icon.icns',
  'icon.png',
  '32x32.png',
  '64x64.png',
  '128x128.png',
  '128x128@2x.png',
]) {
  copyFileSync(join(desktop, file), join(icons, file));
}

// The web app. Browsers keep a favicon by its URL, so a new design needs new
// file names (and index.html and vite.config.ts to match) to replace the old.
const pub = join(app, 'public');
mkdirSync(pub, { recursive: true });
writeFileSync(join(pub, 'yuga-icon.svg'), VARIANTS.rounded);
writeFileSync(join(pub, 'yuga-favicon.svg'), VARIANTS.tab);
// The first design's URL, still remembered by browsers that saw it: without a
// file there it would get the app's HTML and show no icon at all.
writeFileSync(join(pub, 'icon.svg'), VARIANTS.tab);
const tab = join(work, 'tab');
tauri(join(work, 'tab.svg'), '-o', tab);
copyFileSync(join(tab, 'icon.ico'), join(pub, 'favicon.ico'));
const tabSizes = join(work, 'tab-sizes');
tauri(join(work, 'tab.svg'), '-o', tabSizes, '-p', '16', '-p', '32');
// Safari's tabs take a PNG most reliably.
copyFileSync(join(tabSizes, '16x16.png'), join(pub, 'yuga-favicon-16.png'));
copyFileSync(join(tabSizes, '32x32.png'), join(pub, 'yuga-favicon-32.png'));
const webSizes = join(work, 'web-sizes');
tauri(join(work, 'rounded.svg'), '-o', webSizes, '-p', '192', '-p', '512');
copyFileSync(join(webSizes, '192x192.png'), join(pub, 'yuga-icon-192.png'));
copyFileSync(join(webSizes, '512x512.png'), join(pub, 'yuga-icon-512.png'));
const maskable = join(work, 'maskable');
tauri(join(work, 'square.svg'), '-o', maskable, '-p', '180', '-p', '512');
copyFileSync(join(maskable, '512x512.png'), join(pub, 'yuga-icon-maskable-512.png'));
copyFileSync(join(maskable, '180x180.png'), join(pub, 'yuga-touch-icon.png'));

rmSync(work, { recursive: true, force: true });

/** An 8-bit RGBA PNG as RGB, dropping the alpha channel. */
function withoutAlpha(png) {
  const chunks = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    chunks.push({
      type: png.toString('latin1', at + 4, at + 8),
      data: png.subarray(at + 8, at + 8 + length),
    });
    at += 12 + length;
  }
  const header = chunks.find((c) => c.type === 'IHDR').data;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  if (header[8] !== 8 || header[9] !== 6 || header[12] !== 0) {
    throw new Error('Expected an 8-bit RGBA PNG without interlacing.');
  }
  const raw = inflateSync(
    Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)),
  );
  const stride = width * 4;
  const rgb = Buffer.alloc(height * (1 + width * 3));
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const left = i >= 4 ? line[i - 4] : 0;
      const up = previous[i];
      const upLeft = i >= 4 ? previous[i - 4] : 0;
      const p = left + up - upLeft;
      const pa = Math.abs(p - left);
      const pb = Math.abs(p - up);
      const pc = Math.abs(p - upLeft);
      const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      const add = [0, left, up, (left + up) >> 1, paeth][filter];
      line[i] = (line[i] + add) & 0xff;
    }
    const out = y * (1 + width * 3);
    for (let x = 0; x < width; x++) line.copy(rgb, out + 1 + x * 3, x * 4, x * 4 + 3);
    previous = line;
  }
  const rgbHeader = Buffer.from(header);
  rgbHeader[9] = 2;
  return Buffer.concat([
    png.subarray(0, 8),
    pngChunk('IHDR', rgbHeader),
    pngChunk('IDAT', deflateSync(rgb, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}
