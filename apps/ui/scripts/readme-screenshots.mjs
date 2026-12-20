// Retakes the README screenshots from the fixture desk, in light and dark, for one locale.
//
//   pnpm --filter @starvessel/ui exec node scripts/readme-screenshots.mjs --locale en
//   pnpm --filter @starvessel/ui exec node scripts/readme-screenshots.mjs --locale zh
//
// zh writes to docs/assets/, every other locale to docs/assets/<locale>/ (override with --out).
// Playwright Chromium is a stand-in renderer here: it is fine for documentation images, and
// never a substitute for checking the real WKWebView / WebView2 on hardware.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const uiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const locale = flag('locale', 'zh');
const outDir = path.resolve(
  flag('out', path.join(uiRoot, '../../docs/assets', locale === 'zh' ? '' : locale)),
);
const browserLocale = locale === 'zh' ? 'zh-CN' : 'en-US';

/** Captions of the composed "three apertures" figure; everything else comes from the app itself. */
const FIGURE = {
  zh: {
    rest: ['静息', '156px'],
    panel: ['侧栏', '⌘. · 348px'],
    full: ['全景', '⌘⇧. · 64/36'],
    legend: '怎么读这把尺',
    rows: [
      ['hatch', '斜纹', '复用的缓存，不重算'],
      ['solid', '实心', '本轮新算的部分'],
      ['hollow', '空心格', '尾插锚点，0 击穿'],
      ['blank', '留白', '窗口里还剩的余量'],
      ['signal', '朱红', '只表示一件事：在等你'],
    ],
  },
  en: {
    rest: ['At rest', '156px'],
    panel: ['Side panel', '⌘. · 348px'],
    full: ['Fullscreen', '⌘⇧. · 64/36'],
    legend: 'How to read the ruler',
    rows: [
      ['hatch', 'Hatch', 'Reused cache, not recomputed'],
      ['solid', 'Solid', 'Computed this turn'],
      ['hollow', 'Hollow cell', 'Tail anchor, zero cache busts'],
      ['blank', 'Blank', 'Headroom left in the window'],
      ['signal', 'Vermilion', 'One meaning: waiting on you'],
    ],
  },
};

const server = await createServer({
  root: uiRoot,
  logLevel: 'error',
  server: { port: 14520, strictPort: false, host: '127.0.0.1' },
});
await server.listen();
const baseURL = server.resolvedUrls.local[0];
const browser = await chromium.launch();
await mkdir(outDir, { recursive: true });

async function save(name, scheme, buffer) {
  const file = path.join(outDir, `${name}-${scheme}.png`);
  await writeFile(file, buffer);
  console.log(path.relative(process.cwd(), file));
}

/** Padded bounding box around one or two elements, clamped to the viewport. */
async function clipAround(page, { top, bottom = top, left = top, pad = 24, padTop = pad, padBottom = pad }) {
  const size = page.viewportSize();
  const [t, b, l] = await Promise.all([top, bottom, left].map((locator) => locator.boundingBox()));
  const y = Math.max(0, t.y - padTop);
  const x = Math.max(0, l.x - pad);
  return {
    x,
    y,
    width: Math.min(size.width - x, l.width + pad * 2),
    height: Math.min(size.height - y, b.y + b.height + padBottom - y),
  };
}

async function openDesk(context, width, height) {
  const page = await context.newPage();
  await page.setViewportSize({ width, height });
  await page.goto(baseURL);
  await page.getByTestId('turn-stream-scroller').waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function openFullscreenLens(page, tab) {
  await page.getByTestId('toggle-luminous-lens').click();
  await page.getByTestId('lens-expand-btn').click();
  await page.getByTestId('fs-context-observatory').waitFor();
  if (tab) await page.getByTestId(`lens-tab-${tab}`).click();
}

for (const scheme of ['light', 'dark']) {
  const context = await browser.newContext({
    baseURL,
    locale: browserLocale,
    colorScheme: scheme,
    reducedMotion: 'reduce',
    deviceScaleFactor: 2,
  });

  // 1 · The whole desk, the step rows of turn 02, and the bottom decision zone
  let page = await openDesk(context, 1120, 700);
  const turnRows = page.locator('.sv-turn-row');
  const turnNo = (no) => turnRows.filter({ has: page.locator('.sv-turn-no', { hasText: no }) }).first();
  /** Scrolls the stream so the given turn starts a little below the top bar, never cut in half. */
  const alignTurn = async (no) => {
    await turnNo(no).evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      el.closest('[data-testid="turn-stream-scroller"]').scrollTop -= 28;
    });
  };
  await alignTurn('02');
  await save('desk', scheme, await page.screenshot());

  const peer = page.getByTestId('peer-subtrack-card');
  const confirm = page.getByTestId('confirm-card-full');
  const decisionClip = await clipAround(page, { top: peer, left: confirm, padTop: 44 });
  decisionClip.height = page.viewportSize().height - decisionClip.y;
  await save('decision', scheme, await page.screenshot({ clip: decisionClip }));

  await alignTurn('02');
  const second = await turnNo('02').boundingBox();
  const third = await turnNo('03').boundingBox();
  await save(
    'steps',
    scheme,
    await page.screenshot({
      clip: { x: second.x - 16, y: second.y - 16, width: second.width + 40, height: third.y - second.y - 8 },
    }),
  );

  // 2 · The three apertures: ruler at rest, side panel, fullscreen
  await page.setViewportSize({ width: 1120, height: 580 });
  const gaugeShot = await page.getByTestId('context-gauge').screenshot();
  await page.getByTestId('toggle-luminous-lens').click();
  const panelShot = await page.getByTestId('luminous-lens-panel').screenshot();
  await page.close();

  // 3 · Fullscreen Lens: loop and context, rules, branches
  page = await openDesk(context, 1120, 700);
  await openFullscreenLens(page);
  const fullShot = await page.screenshot();
  await save('lens', scheme, fullShot);

  await page.getByTestId('lens-tab-rules').click();
  await page.getByTestId('fs-rules-kanban').waitFor();
  const lastSlot = page.getByTestId('kanban-slot-before_stop');
  const rulesBottom = await lastSlot.boundingBox();
  await save(
    'rules',
    scheme,
    await page.screenshot({
      clip: { x: 0, y: 0, width: 1120, height: Math.min(700, rulesBottom.y + rulesBottom.height + 28) },
    }),
  );

  await page.getByTestId('lens-tab-branches').click();
  await page.getByTestId('fs-branches-split').waitFor();
  await save('branches', scheme, await page.screenshot({ clip: { x: 0, y: 0, width: 1120, height: 360 } }));
  await page.close();

  // The loop track and the context window read best a little wider than the full-window shot
  page = await openDesk(context, 1440, 1100);
  await openFullscreenLens(page);
  const loop = page.locator('.sv-fs-stage [data-testid="loop-kinetic-stage"]');
  await save('loop', scheme, await page.screenshot({ clip: await clipAround(page, { top: loop }) }));
  const contextBlock = loop.locator('xpath=following-sibling::*[1]/*[1]');
  const bucketGrid = page.getByTestId('fs-bucket-grid');
  await save(
    'context',
    scheme,
    await page.screenshot({ clip: await clipAround(page, { top: contextBlock, bottom: bucketGrid, left: loop }) }),
  );

  // 4 · Compose the three apertures with a reading legend, using the app's own tokens and fonts
  await page.setViewportSize({ width: 832, height: 900 });
  await page.goto(`${baseURL}?empty=1`);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(
    ({ figure, shots }) => {
      const mono = 'font-family:var(--sv-font-mono);font-size:11px;color:var(--sv-ink-muted)';
      const column = ([title, meta], src) => `
        <div>
          <div style="display:flex;align-items:baseline;gap:8px;padding-bottom:12px;margin-bottom:14px;border-bottom:1px solid var(--sv-ink)">
            <span style="font-size:13px;font-weight:600">${title}</span><span style="${mono}">${meta}</span>
          </div>
          <img src="data:image/png;base64,${src}" style="display:block;width:100%;box-sizing:border-box;border:1px solid var(--sv-border);border-top:2px solid var(--sv-amber)" />
        </div>`;
      const swatch = {
        hatch: '<span class="sv-hatch" style="display:block;width:34px;height:16px"></span>',
        solid: '<span style="display:block;width:34px;height:16px;background:var(--sv-ink)"></span>',
        hollow: '<span style="display:block;box-sizing:border-box;width:34px;height:16px;border:1px solid var(--sv-ink)"></span>',
        blank: '<span style="display:block;width:34px;height:16px;background:var(--sv-border)"></span>',
        signal: '<span style="display:block;width:8px;height:8px;margin-inline:13px;border-radius:50%;background:var(--sv-amber)"></span>',
      };
      const legend = figure.rows
        .map(
          ([kind, title, text]) => `
          <div style="display:grid;grid-template-columns:34px minmax(0,1fr);column-gap:12px;align-items:center;padding:11px 0;border-bottom:1px solid var(--sv-border)">
            ${swatch[kind]}
            <div>
              <div style="font-size:13px;font-weight:600;${kind === 'signal' ? 'color:var(--sv-amber-ink)' : ''}">${title}</div>
              <div style="font-size:12px;line-height:1.5;color:var(--sv-ink-muted)">${text}</div>
            </div>
          </div>`,
        )
        .join('');
      document.body.innerHTML = `
        <div id="sv-figure" style="box-sizing:border-box;width:832px;padding:24px;display:grid;grid-template-columns:156px 348px 232px;column-gap:24px;align-items:start;background:var(--sv-bg);color:var(--sv-ink);font-family:var(--sv-font-sans)">
          ${column(figure.rest, shots.gauge)}
          ${column(figure.panel, shots.panel)}
          <div>
            ${column(figure.full, shots.full)}
            <div style="margin-top:32px;padding-bottom:12px;border-bottom:1px solid var(--sv-ink);font-size:12px;color:var(--sv-ink-muted)">${figure.legend}</div>
            ${legend}
          </div>
        </div>`;
      return Promise.all([...document.images].map((img) => img.decode()));
    },
    {
      figure: FIGURE[locale] ?? FIGURE.en,
      shots: {
        gauge: gaugeShot.toString('base64'),
        panel: panelShot.toString('base64'),
        full: fullShot.toString('base64'),
      },
    },
  );
  await save('lens-states', scheme, await page.locator('#sv-figure').screenshot());

  await context.close();
}

await browser.close();
await server.close();
