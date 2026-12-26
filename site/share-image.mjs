/**
 * Redraws the two 1200×630 link previews from the live first screen.
 * Start the preview first (node site/build.mjs --serve), then: node site/share-image.mjs
 * Uses the Playwright that apps/ui already installs. Needed only when the headline changes.
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../apps/ui/package.json', import.meta.url))('@playwright/test');
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1200, height: 630 }, bypassCSP: true });

for (const [lang, path] of [['zh', ''], ['en', 'en/']]) {
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:4173/starvessel/${path}`);
  await page.addStyleTag({ content: '.top__links, .pill, .hero__cta { display: none !important } .hero__lead { font-size: 25px !important } .top__brand { font-size: 22px } .hero h1 { font-size: min(12vw, 20svh) !important } .hero h1:lang(en) { font-size: min(10.4vw, 13svh) !important }' });
  await page.setViewportSize({ width: 1200, height: 631 });
  await page.setViewportSize({ width: 1200, height: 630 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: fileURLToPath(new URL(`assets/img/share-${lang}.jpg`, import.meta.url)), type: 'jpeg', quality: 88 });
}
await browser.close();
