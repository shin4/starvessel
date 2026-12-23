import { expect, test } from '@playwright/test';

test.describe('StarVessel v2 M0-1 Workbench Gate', () => {
  test('renders Warm Paper & Warm Obsidian themes via compact cycle button with zero dark-mode shadows and proper typography', async ({
    page,
  }) => {
    await page.goto('/');

    // Native <textarea>, NEVER contenteditable
    const textarea = page.getByTestId('composer-textarea');
    await expect(textarea).toBeVisible();
    const tagName = await textarea.evaluate((el) => el.tagName.toLowerCase());
    expect(tagName).toBe('textarea');
    const contentEditableCount = await page.locator('[contenteditable="true"]').count();
    expect(contentEditableCount).toBe(0);

    // Cycle theme from default system -> Carbon Obsidian (dark), then -> Avant-Garde Paper (light)
    const themeBtn = page.getByTestId('theme-cycle-btn');
    await themeBtn.click();
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'dark');
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(darkBg).toBe('rgb(11, 12, 14)'); // #0B0C0E

    // Zero drop shadow in dark mode
    const darkShadow = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--sv-shadow-card').trim(),
    );
    expect(darkShadow).toBe('none');
    const darkFloatShadow = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--sv-shadow-float').trim(),
    );
    expect(darkFloatShadow).toBe('none');

    // Cycle again -> Avant-Garde Paper (light)
    await themeBtn.click();
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'light');
    const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(lightBg).toBe('rgb(247, 246, 243)'); // #F7F6F3

    // Monospace stack must never end with bare `monospace`
    const monoFont = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--sv-font-mono').trim(),
    );
    expect(monoFont).not.toMatch(/,\s*monospace\s*$/i);
  });

  test('downgrades confirmation card into 40px warm amber bar during CJK IME composition without stealing focus', async ({
    page,
  }) => {
    await page.goto('/?spike=1');

    const textarea = page.getByTestId('composer-textarea');
    await expect(page.getByTestId('confirm-card-full')).toBeVisible();

    await textarea.focus();
    await textarea.fill('正在输入中文');
    await textarea.dispatchEvent('compositionstart', { data: 'zhongwen' });

    // Confirm bar downgrades to 40px bar while composing
    const bar = page.getByTestId('ime-confirm-bar-40px');
    await expect(bar).toBeVisible();
    const box = await bar.boundingBox();
    expect(box?.height).toBeCloseTo(40, 1);

    // Focus MUST remain on native <textarea>
    const activeId = await page.evaluate(() => document.activeElement?.id);
    expect(activeId).toBe('sv-composer-input');

    // Pressing Enter while composing must NOT submit or clear draft
    await textarea.press('Enter');
    await expect(textarea).toHaveValue('正在输入中文');

    // End composition — full confirmation card restores cleanly
    await textarea.dispatchEvent('compositionend', { data: '中文' });
    await expect(page.getByTestId('confirm-card-full')).toBeVisible();
  });

  test('enforces strict CSP external-browser remote image placeholder, zero raw HTML, and inert local images', async ({
    page,
  }) => {
    await page.goto('/?spike=1');

    const panel = page.getByTestId('m0-spike-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('button', { name: '测试写入' })).toHaveCount(0);

    // Remote image must not auto-render an <img> tag inside placeholder
    const remotePlaceholder = panel.getByTestId('remote-image-placeholder');
    await expect(remotePlaceholder).toBeVisible();
    await expect(remotePlaceholder.locator('img')).toHaveCount(0);

    // Raw <script> tag must be escaped text, never injected as a DOM script inside panel
    await expect(panel.locator('script')).toHaveCount(0);
    await expect(panel).toContainText('<script>alert("xss")</script>');

    await expect(panel.locator('img, [data-asset-url]')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '本地文件 · docs/jwt-flow.svg' })).toBeVisible();
    await expect(panel).toContainText('已拦截链接: 越界探测');
  });

  test('streams 200 tok/s markdown with smart auto-follow scroll and pauses cleanly when user scrolls up', async ({
    page,
  }) => {
    await page.goto('/?spike=1');
    const scroller = page.getByTestId('turn-stream-scroller');

    // Start 200 tok/s stream stress — scroller should follow content to bottom
    await page.getByTestId('start-stress-btn').click();
    await expect(page.getByText('流式渲染压力验证')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('fps-readout')).toBeVisible();

    // Wait briefly so streamed markdown overflows the scroller
    await expect
      .poll(
        () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight),
        { timeout: 5000 },
      )
      .toBeGreaterThan(120);

    // Auto-follow should keep us near bottom while pinned
    const distBeforeManualScroll = await scroller.evaluate(
      (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
    );
    expect(distBeforeManualScroll).toBeLessThanOrEqual(64);

    // Manually scroll to top -> pauses auto-follow & reveals floating "回到最新" pill
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    const scrollPill = page.getByTestId('scroll-to-bottom-btn');
    await expect(scrollPill).toBeVisible();
    await expect(scrollPill).toContainText('回到最新');

    // Verify auto-follow does NOT yank the user back down while reading history
    await page.waitForTimeout(250);
    const stayedUp = await scroller.evaluate((el) => el.scrollTop);
    expect(stayedUp).toBeLessThan(80);

    // Clicking floating pill scrolls back to bottom and hides the pill
    await scrollPill.click();
    await expect(scrollPill).not.toBeVisible({ timeout: 3000 });
    await expect
      .poll(
        () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
        { timeout: 3000 },
      )
      .toBeLessThanOrEqual(64);
  });
});
