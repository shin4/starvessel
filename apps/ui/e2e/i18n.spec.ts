import { expect, test } from '@playwright/test';

const CJK = /[\u3400-\u9fff]/;

test.describe('StarVessel v2 English interface', () => {
  test.use({ locale: 'en-US' });

  test('follows an English system language and leaves no Chinese in the empty desk', async ({ page }) => {
    await page.goto('/?empty=1');

    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle('StarVessel');
    await expect(page.getByTestId('empty-desk-state')).toContainText('An Agent Harness you can understand');
    await expect(page.getByTestId('toggle-porthole')).toContainText('Porthole');
    await expect(page.getByTestId('open-command-palette')).toHaveCount(0);

    // The empty desk holds no session content, so everything on screen is interface text.
    expect(await page.locator('body').innerText()).not.toMatch(CJK);

    // Same for the settings page, apart from the language's own name on its button.
    await page.getByTestId('empty-configure-key-btn').click();
    const settings = page.getByTestId('settings-dialog');
    await expect(settings).toContainText('Models & keys');
    expect(await settings.innerText()).not.toMatch(CJK);
    await page.getByTestId('settings-section-display').click();
    await expect(page.getByTestId('settings-locale-zh')).toBeVisible();
    expect((await settings.innerText()).replace('中文', '')).not.toMatch(CJK);
  });

  test('shows the demo session and Porthole in English too', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Refactor JWT refresh logic');
    await expect(page.getByTestId('confirm-card-full')).toContainText('Waiting on you');
    await expect(page.getByTestId('peer-subtrack-card')).toHaveCount(0);
    expect(await page.locator('body').innerText()).not.toMatch(CJK);

    await page.getByTestId('toggle-porthole').click();
    await expect(page.getByTestId('turn-steps')).toContainText('Asked to read a file');
    await expect(page.getByTestId('turn-steps')).toContainText('OK to run cargo test --lib auth');
    await expect(page.getByTestId('request-context')).toContainText('Context of request 2');
    await expect(page.getByTestId('request-context')).toContainText('Rules & notes');

    // At the smallest window the longer English buttons stay clear of the drawer and of the command.
    await page.setViewportSize({ width: 960, height: 640 });
    const drawer = (await page.getByTestId('porthole-panel').boundingBox())!;
    const run = (await page.getByTestId('confirm-approve-btn').boundingBox())!;
    const command = (await page.getByTestId('confirm-card-full').getByTitle('cargo test --lib auth').boundingBox())!;
    expect(run.x + run.width).toBeLessThan(drawer.x);
    expect(command.width).toBeGreaterThanOrEqual(160);
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.getByRole('button', { name: /^StarVessel ?Read/ }).click();
    await expect(page.getByTestId('execution-detail')).toContainText('Went into request 2');
    await expect(page.getByTestId('execution-detail')).toContainText('Show in chat');
    expect(await page.locator('body').innerText()).not.toMatch(CJK);

    await page.getByTestId('porthole-tab-rules').click();
    await expect(page.getByTestId('rule-loop')).toContainText('Ran in turn 1, exit code 0');
    await page.getByTestId('add-rule-before_prompt').click();
    expect(await page.locator('body').innerText()).not.toMatch(CJK);

    await page.keyboard.press('Control+Shift+f');
    await expect(page.getByTestId('branch-graph')).toContainText('Forked from 03');
    expect(await page.locator('body').innerText()).not.toMatch(CJK);
  });

  test('switches language live from settings and remembers a pinned choice', async ({ page }) => {
    await page.goto('/?empty=1');
    await page.getByTestId('empty-configure-key-btn').click();
    const settings = page.getByTestId('settings-dialog');
    await page.getByTestId('settings-section-display').click();
    await expect(page.getByTestId('settings-locale-system')).toHaveAttribute('aria-pressed', 'true');

    // Pin Chinese: the open page re-renders in place, no reload
    await page.getByTestId('settings-locale-zh').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(settings).toContainText('模型与密钥');
    await expect(page.getByTestId('settings-locale-zh')).toHaveAttribute('aria-pressed', 'true');

    // The pin survives a reload even though the system language is English
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(page.getByTestId('empty-desk-state')).toContainText('看得懂的 Agent Harness');

    // Back to following the system
    await page.getByTestId('empty-configure-key-btn').click();
    await page.getByTestId('settings-section-display').click();
    await page.getByTestId('settings-locale-system').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(settings).toContainText('Models & keys');
    expect(await page.evaluate(() => window.localStorage.getItem('sv-locale'))).toBeNull();
  });
});
