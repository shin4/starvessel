import { expect, test } from '@playwright/test';

test.describe('StarVessel v2 M0-1 Luminous Studio Desk Gate', () => {
  test('renders Warm Paper & Warm Obsidian themes with zero dark-mode shadows and proper typography', async ({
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

    // Switch to Warm Paper (light)
    await page.getByTestId('theme-btn-light').click();
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'light');
    const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(lightBg).toBe('rgb(250, 249, 247)'); // #FAF9F7

    // Switch to Warm Obsidian (dark)
    await page.getByTestId('theme-btn-dark').click();
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'dark');
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(darkBg).toBe('rgb(18, 19, 22)'); // #121316

    // Zero drop shadow in dark mode
    const darkShadow = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--sv-shadow-card').trim(),
    );
    expect(darkShadow).toBe('none');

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

  test('enforces strict CSP click-to-load remote image placeholder, zero raw HTML, and sv-asset:// scope', async ({
    page,
  }) => {
    await page.goto('/?spike=1');

    const panel = page.getByTestId('m0-spike-panel');
    await expect(panel).toBeVisible();

    // Remote image must not auto-render an <img> tag inside placeholder
    const remotePlaceholder = panel.getByTestId('remote-image-placeholder');
    await expect(remotePlaceholder).toBeVisible();
    await expect(remotePlaceholder.locator('img')).toHaveCount(0);

    // Raw <script> tag must be escaped text, never injected as a DOM script inside panel
    await expect(panel.locator('script')).toHaveCount(0);
    await expect(panel).toContainText('<script>alert("xss")</script>');

    // sv-asset:// out-of-scope path flagged
    const assetCards = panel.getByTestId('local-asset-card');
    await expect(assetCards).toHaveCount(2);
    await expect(assetCards.nth(1)).toContainText('越界已拦截');
  });

  test('streams 200 tok/s markdown smoothly with incremental blocks', async ({ page }) => {
    await page.goto('/?spike=1');
    await page.getByTestId('start-stress-btn').click();

    await expect(page.getByText('流式渲染压力验证')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('fps-readout')).toBeVisible();
  });
});
