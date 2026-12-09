// Renders Porcelana, Kinbot's own character (web/src/components/kinbot/KinbotMark.tsx), in every mood the landing shows,
// as 640 px PNGs (4x the 160 px canvas): public/assets/faces/kinbot-{mood}.png.
// Porcelana is drawn by CSS (web/src/logo.css), so this one needs a browser to rasterise it.
//
// Run: bun scripts/render-kinbot-faces.mjs
//   PLAYWRIGHT_CORE=<path to playwright-core>  CHROME_PATH=<chromium binary>   (defaults: the global bun install, ms-playwright)
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = path.resolve(root, '../web/src');
const out = path.join(root, 'public/assets/faces');

// KinbotMark resolves react from the landing's node_modules when it lives under it: stage a copy there.
const stage = path.join(root, 'node_modules/.kinbot-face-src');
await mkdir(path.join(stage, 'components/kinbot'), { recursive: true });
await mkdir(path.join(stage, 'lib/kinbot'), { recursive: true });
await copyFile(path.join(web, 'components/kinbot/KinbotMark.tsx'), path.join(stage, 'components/kinbot/KinbotMark.tsx'));
await copyFile(path.join(web, 'lib/kinbot/kinbotMood.ts'), path.join(stage, 'lib/kinbot/kinbotMood.ts'));
const { KinbotMark } = await import(pathToFileURL(path.join(stage, 'components/kinbot/KinbotMark.tsx')).href);
const { KINBOT_MOODS, lampFor } = await import(pathToFileURL(path.join(stage, 'lib/kinbot/kinbotMood.ts')).href);

const CANVAS = 160;
const SIZE = 102.4; // the old renders' framing: the mark's 128 box at 0.8, centred
const css = await readFile(path.join(web, 'logo.css'), 'utf8');
const cells = KINBOT_MOODS.map((mood) => {
  const svg = renderToStaticMarkup(createElement(KinbotMark, { size: SIZE, state: lampFor(mood, 'ok'), mood }));
  return `<div class="cell" id="${mood}">${svg}</div>`;
}).join('');
const html = `<!doctype html><html class="dark"><head><style>${css}
html,body{margin:0;background:transparent}
.cell{width:${CANVAS}px;height:${CANVAS}px;display:flex;align-items:center;justify-content:center;margin:0 0 8px}
</style></head><body>${cells}</body></html>`;

const { chromium } = await import(process.env.PLAYWRIGHT_CORE ?? `${homedir()}/.bun/install/global/node_modules/playwright-core/index.mjs`);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? `${homedir()}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`,
  args: ['--no-sandbox'],
});
try {
  const page = await browser.newPage({ viewport: { width: CANVAS, height: 1800 }, deviceScaleFactor: 4, reducedMotion: 'reduce' });
  await page.setContent(html);
  for (const mood of KINBOT_MOODS) {
    await page.locator(`#${mood}`).screenshot({ path: path.join(out, `kinbot-${mood}.png`), omitBackground: true });
    console.log('kinbot', mood);
  }
} finally {
  await browser.close();
  await rm(stage, { recursive: true, force: true });
}
