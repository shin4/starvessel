// Retakes the README screenshots from the fixture desk, in light and dark, for one locale.
//
//   pnpm --filter @starvessel/ui run shots:readme -- --locale en
//   pnpm --filter @starvessel/ui run shots:readme -- --locale zh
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

/** Captions of the composed "two-state Porthole" figure; everything else comes from the app itself. */
const FIGURE = {
  zh: {
    rest: ['静息胶囊', '顶栏右上角'],
    panel: ['推开舷窗', '⌘. · 380px 抽屉'],
    legend: '怎么读这把尺',
    rows: [
      ['hatch', '斜纹', '服务商报告的缓存复用量'],
      ['solid', '实心', '本次请求估算的新算部分'],
      ['blank', '留白', '窗口里还剩的余量'],
      ['signal', '朱红', '只表示一件事：在等你'],
    ],
  },
  en: {
    rest: ['At rest', 'Top-bar pill'],
    panel: ['Open Porthole', '⌘. · 380px drawer'],
    legend: 'How to read the bar',
    rows: [
      ['hatch', 'Hatch', 'Cache reads reported by the provider'],
      ['solid', 'Solid', 'Estimated fresh input for this request'],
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

/** Resize the window so one of the drawer's lists shows whole, with no empty space under it. */
async function fitWindow(page, list) {
  const { width, height } = page.viewportSize();
  const missing = await list.evaluate((el) => {
    el.scrollTop = 0;
    const end = el.lastElementChild.getBoundingClientRect().bottom + parseFloat(getComputedStyle(el).paddingBottom);
    return Math.ceil(end - el.getBoundingClientRect().bottom);
  });
  await page.setViewportSize({ width, height: height + missing });
  await page.mouse.move(0, 0);
}

async function openDesk(context, width, height) {
  const page = await context.newPage();
  await page.setViewportSize({ width, height });
  await page.goto(baseURL);
  await page.getByTestId('turn-stream-scroller').waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

for (const scheme of ['light', 'dark']) {
  const context = await browser.newContext({
    baseURL,
    locale: browserLocale,
    colorScheme: scheme,
    reducedMotion: 'reduce',
    deviceScaleFactor: 2,
  });

  // 1 · Quiet two-column desk at rest, decision zone, and expanded step rows of turn 02
  let page = await openDesk(context, 1120, 700);
  const turnNo = (p, no) => p.locator('.sv-turn-row').filter({ has: p.locator('.sv-turn-no', { hasText: no }) }).first();
  const alignTurn = async (p, no) => {
    await turnNo(p, no).evaluate((el) => {
      const scroller = el.closest('[data-testid="turn-stream-scroller"]');
      // Nudge scroll up first so TurnStream's auto-follow unpins before we align
      scroller.scrollTop = 0;
      el.scrollIntoView({ block: 'start' });
      scroller.scrollTop = Math.max(0, scroller.scrollTop - 24);
    });
    await p.waitForTimeout(40);
  };
  await alignTurn(page, '02');
  await save('desk', scheme, await page.screenshot());

  // Capture the TopBar Porthole pill at rest for the two-state figure
  const topBarBox = await page.locator('header').boundingBox();
  const label = await page.getByTestId('toggle-porthole').locator('..').boundingBox();
  const pillShot = await page.screenshot({
    clip: {
      x: label.x - 12,
      y: topBarBox.y,
      width: topBarBox.x + topBarBox.width - label.x + 12,
      height: topBarBox.height,
    },
  });

  const confirm = page.getByTestId('confirm-card-full');
  const decisionClip = await clipAround(page, { top: turnNo(page, '03'), left: confirm, padTop: 12 });
  decisionClip.height = page.viewportSize().height - decisionClip.y;
  await save('decision', scheme, await page.screenshot({ clip: decisionClip }));

  // Expand Turn 02's collapsed process line so readers see what sits inside when clicked
  await page.getByTestId('process-summary-toggle').nth(1).click();
  await alignTurn(page, '02');
  const second = await turnNo(page, '02').boundingBox();
  const third = await turnNo(page, '03').boundingBox();
  const scrollerBox = await page.getByTestId('turn-stream-scroller').boundingBox();
  const clipY = Math.max(scrollerBox.y + 2, second.y - 14);
  await save(
    'steps',
    scheme,
    await page.screenshot({
      clip: { x: second.x - 16, y: clipY, width: second.width + 40, height: third.y - clipY - 24 },
    }),
  );
  await page.close();

  // Session model switcher in the idle composer, with an unsent draft.
  page = await openDesk(context, 1120, 700);
  await page.getByTestId('confirm-approve-btn').click();
  await page.getByTestId('composer-textarea').fill(
    locale === 'zh' ? '再检查一次刷新令牌的过期逻辑。' : 'Double-check how refresh tokens expire.',
  );
  await page.getByTestId('model-trigger').click();
  const menu = page.getByTestId('model-picker');
  await menu.getByText('OpenAI', { exact: true }).click();
  await menu.getByText('gpt-6.3-astra', { exact: true }).hover();
  await page.getByTestId('desk-toast').waitFor({ state: 'hidden' });
  await save('models', scheme, await page.screenshot());
  await page.close();

  // 2 · Open the single 380px Porthole drawer: full view, loop crop, context crop, rules, branches
  page = await openDesk(context, 1120, 740);
  await page.getByTestId('toggle-porthole').click();
  const panel = page.getByTestId('porthole-panel');
  await panel.waitFor();
  await alignTurn(page, '02');
  await save('lens', scheme, await page.screenshot());

  const panelShot = await panel.screenshot();

  // What one request held, with its exact file paths.
  await page.setViewportSize({ width: 1120, height: 1000 });
  await page.getByTestId('ctx-bucket-files_and_tools').click();
  await page.mouse.move(0, 0);
  await save('context', scheme, await panel.getByTestId('request-context').screenshot());

  // A completed turn: two requests, and the test result that went from one into the next.
  await panel.getByTestId('porthole-prev-turn').click();
  await panel.getByTestId('inspect-execution').filter({ hasText: 'cargo test' }).click();
  const stage = panel.getByTestId('loop-kinetic-stage');
  await fitWindow(page, stage);
  await save('loop', scheme, await stage.screenshot());
  await panel.getByTestId('porthole-next-turn').click();

  // Rules tab (5 plain-language checkpoints on the loop)
  await page.getByTestId('porthole-tab-rules').click();
  await fitWindow(page, page.getByTestId('rule-loop'));
  await save('rules', scheme, await panel.screenshot());

  // Fork to reveal the on-demand Branches tab
  await page.keyboard.press('Control+Shift+f');
  await fitWindow(page, page.getByTestId('branch-graph'));
  await save('branches', scheme, await panel.screenshot());
  await page.close();

  // 3 · Compose the two-state Porthole figure (TopBar pill + reading legend | 380px drawer)
  page = await openDesk(context, 832, 860);
  await page.goto(`${baseURL}?empty=1`);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(
    ({ figure, shots }) => {
      const mono = 'font-family:var(--sv-font-mono);font-size:11px;color:var(--sv-ink-muted)';
      const head = ([title, meta]) => `
        <div style="display:flex;align-items:baseline;gap:8px;padding-bottom:12px;margin-bottom:14px;border-bottom:1px solid var(--sv-ink)">
          <span style="font-size:13px;font-weight:600">${title}</span><span style="${mono}">${meta}</span>
        </div>`;
      const swatch = {
        hatch: '<span class="sv-hatch" style="display:block;width:34px;height:16px"></span>',
        solid: '<span style="display:block;width:34px;height:16px;background:var(--sv-ink)"></span>',
        blank: '<span style="display:block;width:34px;height:16px;background:var(--sv-surface);border:1px solid var(--sv-border);box-sizing:border-box"></span>',
        signal: '<span style="display:block;width:8px;height:8px;margin-inline:13px;border-radius:50%;background:var(--sv-amber)"></span>',
      };
      const legend = figure.rows
        .map(
          ([kind, title, text]) => `
          <div style="display:grid;grid-template-columns:34px minmax(0,1fr);column-gap:12px;align-items:center;padding:12px 0;border-bottom:1px solid var(--sv-border)">
            ${swatch[kind]}
            <div>
              <div style="font-size:13px;font-weight:600;${kind === 'signal' ? 'color:var(--sv-amber-ink)' : ''}">${title}</div>
              <div style="font-size:12px;line-height:1.5;color:var(--sv-ink-muted)">${text}</div>
            </div>
          </div>`,
        )
        .join('');
      document.body.innerHTML = `
        <div id="sv-figure" style="box-sizing:border-box;width:832px;padding:24px;display:grid;grid-template-columns:360px 380px;column-gap:44px;align-items:start;background:var(--sv-bg);color:var(--sv-ink);font-family:var(--sv-font-sans)">
          <div>
            ${head(figure.rest)}
            <img src="data:image/png;base64,${shots.pill}" style="display:block;width:100%;box-sizing:border-box;border:1px solid var(--sv-border);border-top:2px solid var(--sv-amber)" />
            <div style="margin-top:32px;padding-bottom:12px;border-bottom:1px solid var(--sv-ink);font-size:12px;color:var(--sv-ink-muted)">${figure.legend}</div>
            ${legend}
          </div>
          <div>
            ${head(figure.panel)}
            <img src="data:image/png;base64,${shots.panel}" style="display:block;width:100%;box-sizing:border-box;border:1px solid var(--sv-border);border-top:2px solid var(--sv-amber)" />
          </div>
        </div>`;
      return Promise.all([...document.images].map((img) => img.decode()));
    },
    {
      figure: FIGURE[locale] ?? FIGURE.en,
      shots: {
        pill: pillShot.toString('base64'),
        panel: panelShot.toString('base64'),
      },
    },
  );
  await save('lens-states', scheme, await page.locator('#sv-figure').screenshot());

  await context.close();
}

await browser.close();
await server.close();
