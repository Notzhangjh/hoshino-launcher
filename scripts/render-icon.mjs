/**
 * Render assets/icon.svg to PNG sizes and pack a Windows .ico.
 * Usage: node scripts/render-icon.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '..');
const svg = fs.readFileSync(path.join(root, 'assets', 'icon.svg'), 'utf8');
const executablePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sizes = [16, 24, 32, 48, 64, 128, 256, 512];

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--hide-scrollbars', '--disable-gpu'],
});
const pngs = new Map();
try {
  const page = await browser.newPage();
  for (const size of sizes) {
    await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    await page.setContent(
      `<html><head><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:100vw;height:100vh}</style></head><body>${svg}</body></html>`,
      { waitUntil: 'load' },
    );
    const png = await page.screenshot({ omitBackground: true });
    pngs.set(size, png);
  }
} finally {
  await browser.close();
}

for (const [size, png] of pngs) {
  fs.writeFileSync(path.join(root, 'assets', `icon-${size}.png`), png);
}

// ICO with PNG payloads (Vista+ layout): 6-byte header + 16-byte directory entries.
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(icoSizes.length, 4);
const entries = [];
let offset = 6 + 16 * icoSizes.length;
for (const size of icoSizes) {
  const data = pngs.get(size);
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size >= 256 ? 0 : size, 0);
  entry.writeUInt8(size >= 256 ? 0 : size, 1);
  entry.writeUInt8(0, 2);
  entry.writeUInt8(0, 3);
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(data.length, 8);
  entry.writeUInt32LE(offset, 12);
  entries.push(entry);
  offset += data.length;
}
const ico = Buffer.concat([header, ...entries, ...icoSizes.map((s) => pngs.get(s))]);
fs.writeFileSync(path.join(root, 'assets', 'icon.ico'), ico);

fs.mkdirSync(path.join(root, 'public'), { recursive: true });
fs.copyFileSync(path.join(root, 'assets', 'icon-512.png'), path.join(root, 'public', 'icon.png'));
fs.copyFileSync(path.join(root, 'assets', 'icon.svg'), path.join(root, 'public', 'favicon.svg'));
console.log('icon.ico', ico.length, 'bytes');
