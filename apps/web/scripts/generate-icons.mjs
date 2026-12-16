// Renders public/icon.svg into the PNG icons referenced by the manifest. Run: npm run icons
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const publicDir = new URL('../public/', import.meta.url);
const svg = await readFile(new URL('icon.svg', publicDir), 'utf8');
const fullBleed = svg.replace(' rx="112"', '');

const targets = [
  { file: 'icon-192.png', size: 192, source: svg, transparent: true },
  { file: 'icon-512.png', size: 512, source: svg, transparent: true },
  { file: 'icon-maskable-512.png', size: 512, source: fullBleed, transparent: false },
  { file: 'apple-touch-icon.png', size: 180, source: fullBleed, transparent: false },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const { file, size, source, transparent } of targets) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${source}`);
    const png = await page.screenshot({ omitBackground: transparent, clip: { x: 0, y: 0, width: size, height: size } });
    await writeFile(new URL(file, publicDir), png);
    console.log(`Wrote ${fileURLToPath(new URL(file, publicDir))}`);
  }
} finally {
  await browser.close();
}
