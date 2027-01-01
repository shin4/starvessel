import { expect, test } from '@playwright/test';

test.describe('StarVessel v2 Streamlined Porthole Desk Interactions', () => {
  test('asks before sending history to a different or unknown provider and preserves cancelled drafts', async ({ page }) => {
    await page.goto('/');
    const rail = page.getByRole('navigation');
    const draft = page.getByTestId('composer-textarea');
    const dialog = page.getByRole('dialog', { name: '确认接收会话历史的服务商' });
    await rail.getByText('排查 WebView2 中文输入法候选窗').click();
    await expect(page.getByText('deepseek / deepseek-flash', { exact: true }).first()).toBeVisible();
    await draft.fill('继续检查');
    await draft.press('Enter');
    await expect(dialog).toContainText('anthropic');
    await expect(dialog).toContainText('deepseek-flash');
    await dialog.getByText('取消').click();
    await expect(draft).toHaveValue('继续检查');
    await page.getByTestId('composer-submit').click();
    await dialog.getByText('确认发送').click();
    await expect(page.getByText('已收到你的输入：「继续检查」')).toBeVisible();
    await expect(page.getByTestId('composer-submit')).toHaveText('发送');
    await draft.fill('再检查一次');
    await page.getByTestId('composer-submit').click();
    await expect(page.getByText('已收到你的输入：「再检查一次」')).toBeVisible();
    await expect(page.getByTestId('composer-submit')).toHaveText('发送');
    await rail.getByText('梳理 Rust Sans-I/O 边界清单').click();
    await draft.fill('旧会话');
    await draft.press('Enter');
    await expect(dialog).toContainText('未记录上次的服务商');
    await page.keyboard.press('Escape');
    await expect(draft).toHaveValue('旧会话');
  });

  test('clears credentials on dismissal and refuses a late form submission', async ({ page }) => {
    await page.goto('/');
    const settings = page.getByTestId('open-settings-btn');
    const input = page.getByTestId('keychain-apikey-input');
    const deepseek = page.getByTestId('provider-btn-deepseek');
    await settings.click();
    await expect(deepseek).toContainText('9f2a');
    await deepseek.click();
    await input.fill('unsaved-on-escape');
    await input.press('Escape');
    await expect(input).toBeHidden();
    await expect(input).toHaveValue('');

    await settings.click();
    await expect(deepseek).toContainText('9f2a');
    await input.fill('unsaved-on-close');
    // Native close() hides the dialog before the browser dispatches its close event.
    await input.evaluate((el: HTMLInputElement) => {
      el.closest('dialog')!.close();
      el.form!.requestSubmit();
    });
    await expect(input).toHaveValue('');
    await settings.click();
    await expect(input).toBeEditable();
    await expect(input).toHaveValue('');
    await expect(deepseek).toContainText('9f2a');
    await expect(page.getByTestId('keychain-save-btn')).toBeDisabled();
  });

  test('keeps retired shortcuts inert while Enter steers and Stop cancels the run', async ({ page }) => {
    await page.goto('/?spike=1');
    await page.getByTestId('confirm-approve-btn').click();
    const draft = page.getByTestId('composer-textarea');
    const submit = page.getByTestId('composer-submit');
    await expect(submit).toHaveText('发送');
    await draft.fill('保留草稿');
    for (const key of ['Control+Enter', 'Alt+Enter', 'Meta+Enter']) {
      await draft.press(key);
      await expect(draft).toHaveValue('保留草稿');
    }
    await page.getByTestId('start-stress-btn').click();
    await expect(submit).toHaveText('插话');
    await expect(page.getByTestId('composer-followup-btn')).toHaveCount(0);
    await draft.press('Control+Enter');
    await expect(draft).toHaveValue('保留草稿');
    await draft.press('Enter');
    await expect(draft).toHaveValue('');
    await expect(page.getByTestId('turn-stream-scroller').getByText('保留草稿', { exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: '停止', exact: true }).click();
    await expect(submit).toHaveText('发送');
  });

  test('supports multi-note editing, routine process folding, honest undo, on-demand forks, and plain-language rule creation', async ({
    page,
  }) => {
    await page.goto('/');

    // 1. 「让 AI 记住」 inline notes bar (clean, zero intrusive hover popover)
    await expect(page.getByTestId('composer-notes-btn')).toContainText('让 AI 记住');
    await expect(page.getByTestId('pinned-notes-bar')).toContainText('让 AI 记住：');

    await page.getByTestId('add-note-btn').click();
    const noteInput = page.getByTestId('new-note-input');
    await noteInput.fill('仅用标准库与现有依赖');
    await noteInput.press('Enter');
    await expect(page.getByTestId('pinned-notes-bar')).toContainText('仅用标准库与现有依赖');
    await page.getByRole('button', { name: '移除要求 仅用标准库与现有依赖' }).click();
    await expect(page.getByTestId('pinned-notes-bar')).not.toContainText('仅用标准库与现有依赖');

    // 2. Settled routine process steps fold to one quiet line and expand on click
    const processToggle = page.getByTestId('process-summary-toggle').first();
    await expect(processToggle).toHaveAttribute('aria-expanded', 'false');
    await processToggle.click();
    await expect(processToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('hook-applied-row').first()).toBeVisible();

    // 3. Honest Undo (separates StarVessel edit from external exec changes)
    await page.getByRole('button', { name: '撤回' }).first().click();
    const undoBanner = page.getByTestId('undo-report-banner');
    await expect(undoBanner).toBeVisible();
    await expect(undoBanner).toContainText('已撤回（仅还原 .undo 备份）');
    await expect(undoBanner).toContainText('src/auth.rs');
    await expect(undoBanner).toContainText('外部改动保持原样');

    // 4. Porthole drawer: 2 tabs by default (Inspect | Rules); Branches appears on demand after fork
    await page.getByTestId('toggle-porthole').click();
    const panel = page.getByTestId('porthole-panel');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('porthole-tab-inspect')).toBeVisible();
    await expect(page.getByTestId('porthole-tab-rules')).toBeVisible();
    await expect(page.getByTestId('porthole-tab-branches')).toHaveCount(0);

    await page.keyboard.press('Control+Shift+f');
    await expect(page.getByTestId('desk-toast')).toContainText('对话已分叉，磁盘文件保持原样');
    await expect(page.getByTestId('porthole-tab-branches')).toBeVisible();
    await expect(panel).toContainText('分支 B · 原子版本号');

    // 5. Plain-language Rules tab + shell-injection rejection + valid static command save.
    // Where a rule is added decides what it does.
    await page.getByTestId('porthole-tab-rules').click();
    await expect(panel).not.toContainText('before_tool');
    await expect(panel).not.toContainText('add_context');
    await expect(panel.getByRole('button', { name: /新增规则/ })).toHaveCount(2);
    await page.getByTestId('add-rule-before_stop').click();
    await expect(page.getByTestId('rule-name-input')).toBeFocused();
    await page.getByTestId('rule-name-input').fill('交付前运行 clippy');
    await page.getByTestId('rule-content-input').fill('cargo clippy && rm -rf /');
    await page.getByTestId('save-rule-submit').click();
    await expect(page.getByRole('alert')).toContainText('禁止 Shell 拼接符');

    await page.getByTestId('rule-content-input').fill('cargo clippy --workspace');
    await page.getByTestId('save-rule-submit').click();
    await expect(page.getByTestId('rule-slot-before_stop')).toContainText('交付前运行 clippy');
    await expect(page.getByTestId('rule-slot-before_stop')).toContainText('cargo clippy --workspace');
    await page.getByTestId('add-rule-before_prompt').click();
    await page.getByTestId('rule-name-input').fill('提醒先读文档');
    await page.getByTestId('rule-content-input').fill('先看项目说明');
    await page.getByTestId('save-rule-submit').click();
    await expect(page.getByTestId('rule-slot-before_prompt')).toContainText('先看项目说明');
  });

  test('renders quiet two-column desk, TopBar Porthole pill, single 380px drawer, collapsible search, and lean Settings', async ({
    page,
  }) => {
    await page.goto('/');

    // 1. Quiet two-column layout: no permanent 156px right gauge, single 48px TopBar with Porthole pill
    await expect(page.getByTestId('toggle-spike-panel')).toHaveCount(0);
    await expect(page.getByTestId('porthole-panel')).toHaveCount(0);
    const topbarHeight = await page.locator('header').boundingBox();
    expect(topbarHeight?.height).toBeCloseTo(48, 2);

    const portholePill = page.getByTestId('toggle-porthole');
    await expect(portholePill).toBeVisible();
    await expect(portholePill).toContainText('舷窗');
    await expect(portholePill).toContainText('24.6k');
    await expect(portholePill).toHaveAttribute('aria-expanded', 'false');

    // The retired queue action is absent at rest
    await expect(page.getByTestId('composer-followup-btn')).toHaveCount(0);

    await expect(page.getByTestId('m0-spike-panel')).toHaveCount(0);

    // 2. One turn at a glance: every request, and what the newest one held.
    await portholePill.click();
    await expect(portholePill).toHaveAttribute('aria-expanded', 'true');
    const panel = page.getByTestId('porthole-panel');
    await expect(panel).toBeVisible();

    const stage = page.getByTestId('loop-kinetic-stage');
    await expect(stage.getByTestId('turn-steps')).toContainText('tests/auth_test.rs');
    await expect(stage.getByTestId('turn-steps')).toContainText('cargo test --lib auth');
    await expect(stage.getByTestId('model-request')).toHaveCount(2);

    // Turn stepper inside Porthole header
    await expect(page.getByTestId('porthole-turn-label')).toHaveText('03');
    await page.getByTestId('porthole-prev-turn').click();
    await expect(page.getByTestId('porthole-turn-label')).toHaveText('02');
    await page.getByTestId('porthole-next-turn').click();
    await expect(page.getByTestId('porthole-turn-label')).toHaveText('03');

    await expect(page.getByTestId('kinetic-play-btn')).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('open-command-palette')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Single graphic tape (zero text inside) + hairline bucket drill-down
    await expect(page.getByTestId('cache-tape-strip')).toHaveText('');
    await expect(page.getByTestId('tape-cached-seg')).toBeVisible();
    await expect(page.getByTestId('context-legend')).toContainText('复用 19.2k');
    await expect(page.getByTestId('context-legend')).toContainText('窗口已用 19%');
    await expect(page.getByTestId('ctx-bucket-files_and_tools')).toContainText('文件与工具');
    await expect(page.getByTestId('ctx-bucket-detail-conversation')).toHaveCount(0);
    await page.getByTestId('ctx-bucket-conversation').click();
    await expect(page.getByTestId('ctx-bucket-detail-conversation')).toBeVisible();

    // Close Porthole cleanly via close button
    await page.getByTestId('close-porthole-btn').click();
    await expect(panel).toHaveCount(0);

    // 3. Settings <dialog>: zero keychain.get(), immediate plaintext clear
    await page.getByTestId('open-settings-btn').click();
    const dialog = page.getByTestId('settings-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('密钥保存在系统钥匙串。保存后，界面仅显示脱敏提示。');
    const deepseek = page.getByTestId('provider-btn-deepseek');
    await expect(deepseek).toContainText('9f2a');
    await deepseek.click();
    await page.getByTestId('keychain-apikey-input').fill('not-submitted');

    await page.getByTestId('provider-btn-local-magpie').click();
    await expect(page.getByTestId('keychain-apikey-input')).toHaveValue('');
    await expect(page.getByTestId('keychain-save-btn')).toBeDisabled();
    await page.getByTestId('provider-base-url').fill('https://192.0.2.10:3425/v1');
    await page.getByTestId('keychain-apikey-input').fill('sk-magpie-secret-9988');
    await page.getByTestId('keychain-save-btn').click();

    await expect(page.getByTestId('keychain-apikey-input')).toHaveValue('');
    await expect(page.getByTestId('provider-btn-local-magpie')).toContainText('9988');
    await expect(deepseek).toContainText('9f2a');
    await expect(page.getByTestId('provider-btn-local-magpie')).toContainText('192.0.2.10:3425');

    await dialog.getByRole('button', { name: '返回', exact: true }).click();
    await expect(dialog).not.toBeVisible();

    // 4. Native popover="auto" TrustMode & scope switcher in LeftRail clean single-row footer
    const leftRail = page.getByRole('navigation', { name: '会话侧栏' });
    await expect(leftRail).toContainText('星舟');
    await expect(leftRail.getByText('无系统沙箱')).not.toBeVisible();

    const trustTrigger = page.getByTestId('trust-popover-trigger');
    const trustPopover = page.getByTestId('trust-popover');
    await expect(trustPopover).not.toBeVisible();
    await trustTrigger.click();
    await expect(trustPopover).toBeVisible();
    await expect(trustPopover).toContainText('无系统沙箱');
    await page.getByTestId('trust-scope-session').click();
    await expect(page.getByTestId('desk-toast')).toContainText('仅本会话生效');
    await page.getByTestId('trust-mode-ask').click();
    await expect(trustPopover).not.toBeVisible();
    await expect(trustTrigger).toContainText('每次问我');

    // 5. Pure-chat session + collapsible search icon when <= 5 sessions
    await page.getByTestId('new-chat-session').click();
    await expect(page.getByTestId('desk-toast')).toContainText('纯对话会话');
    await expect(page.getByRole('button', { name: '+ 绑定目录' })).toBeVisible();

    await page.getByTestId('toggle-session-search').click();
    const search = page.getByTestId('session-search-input');
    await search.fill('并发');
    await expect(page.getByText(/命中 \d+ 条可见文本/)).toBeVisible();
  });

  test('renders calm Chinese onboarding when listSessions() is empty and transitions cleanly to a new session', async ({
    page,
  }) => {
    await page.goto('/?empty=1');

    const emptyState = page.getByTestId('empty-desk-state');
    await expect(emptyState).toBeVisible();
    const chatOnly = page.getByText('纯对话 · 未启用本地工具');
    await expect(chatOnly).toHaveCount(0);
    await expect(emptyState).toContainText('星舟');
    await expect(emptyState).toContainText('看得懂的 Agent Harness');
    await expect(emptyState).not.toContainText('明窗');

    // Open BYOK Settings directly from empty onboarding
    await page.getByTestId('empty-configure-key-btn').click();
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    await expect(page.locator('#sv-settings-peers')).toHaveCount(0);
    await page.getByRole('button', { name: '返回', exact: true }).click();

    // Start pure chat session -> empty state disappears and composer becomes active
    await page.getByTestId('empty-new-chat-btn').click();
    await expect(emptyState).not.toBeVisible();
    await expect(page.getByTestId('composer-submit')).toBeDisabled();
    const input = page.getByTestId('composer-textarea');
    await input.fill('看看目录下的文件');
    await expect(page.getByTestId('composer-submit')).toBeEnabled();
    await expect(chatOnly).toBeVisible();
    await expect(input).toHaveAccessibleDescription('纯对话 · 未启用本地工具');
    await page.getByRole('button', { name: '绑定目录并新建会话' }).click();
    await expect(page.getByRole('heading', { name: '新工作台 · starvessel-sandbox-demo' })).toBeVisible();
    await expect(chatOnly).toHaveCount(0);
    await expect(input).toHaveValue('看看目录下的文件');
  });

  test('handles live thought_delta/text_delta streaming upsert, EditArgs validation, and HostMismatch error recovery', async ({
    page,
  }) => {
    await page.goto('/');

    // 1. EditArgs validation error keeps card open; fixing JSON resolves cleanly and renders routine summary
    await page.getByTestId('confirm-edit-args-btn').click();
    const argsTextarea = page.getByTestId('confirm-edit-args-textarea');
    await argsTextarea.fill('{invalid json');
    await page.getByTestId('confirm-edit-submit-btn').click();
    await expect(page.getByTestId('confirm-error-alert')).toContainText('合法的 JSON 对象');
    await expect(page.getByTestId('confirm-card-full')).toBeVisible();

    await argsTextarea.fill('{"command": "cargo test --lib auth -- --nocapture"}');
    await page.getByTestId('confirm-edit-submit-btn').click();
    await expect(page.getByTestId('confirm-card-full')).not.toBeVisible();
    await expect(page.getByTestId('process-summary-toggle').last()).toContainText('改参后校验通过，命令退出码 0');

    // 2. HostMismatch error preserves draft and surfaces one-click recovery into SettingsDialog
    const composer = page.getByTestId('composer-textarea');
    await composer.fill('__HOST_MISMATCH__');
    await page.getByTestId('composer-submit').click();

    const errBanner = page.getByTestId('desk-error-banner');
    await expect(errBanner).toBeVisible();
    await expect(errBanner).toContainText('主机或端口已变化');
    await expect(composer).toHaveValue('__HOST_MISMATCH__');

    await page.getByTestId('error-open-settings-btn').click();
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    await expect(page.locator('#sv-settings-peers')).toHaveCount(0);
    await page.getByRole('button', { name: '返回', exact: true }).click();

    // 3. Normal live stream (thought_delta + text_delta before durable entry_added) renders cleanly once
    await composer.fill('验证活流渲染不重复');
    await page.getByTestId('composer-submit').click();
    await expect(page.getByText('已收到你的输入：「验证活流渲染不重复」')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('已收到你的输入：「验证活流渲染不重复」')).toHaveCount(1);
  });
});

test('saves LAN HTTP per provider without requiring a key and explains disabled states', async ({ page }) => {
  await page.goto('/');
  const settings = page.getByTestId('open-settings-btn');
  const magpie = page.getByTestId('provider-btn-local-magpie');
  const toggle = page.getByRole('checkbox', { name: '允许局域网明文 HTTP' });
  const save = page.getByRole('button', { name: '保存设置' });
  await settings.click();
  await magpie.click();
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(/明文发送至 \[fc00::\]:3425/);
  await expect(save).toBeDisabled();
  await toggle.check();
  await save.click();
  await page.getByTestId('provider-btn-deepseek').click();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAccessibleDescription(/HTTPS/);
  await page.getByTestId('provider-btn-ollama').click();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAccessibleDescription(/回环/);
  await page.keyboard.press('Escape');
  await settings.click();
  await magpie.click();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await save.click();
  await expect(toggle).not.toBeChecked();
});

test('edits vLLM Base URL with independent, explicit LAN consent and a derived key binding', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('open-settings-btn').click();
  const vllm = page.getByTestId('provider-btn-vllm');
  await vllm.click();
  const url = page.getByTestId('provider-base-url');
  const toggle = page.getByRole('checkbox', { name: '允许局域网明文 HTTP' });
  const key = page.getByTestId('keychain-apikey-input');
  const save = page.getByRole('button', { name: '保存设置' });
  await expect(url).toHaveValue('http://127.0.0.1:8000/v1');
  await expect(toggle).toBeDisabled();
  await url.fill('http://192.0.2.10:8000/v1');
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAccessibleDescription(/必须使用 HTTPS/);
  await expect(save).toBeDisabled();
  await url.fill('http://[fc00::]:8000/v1');
  await toggle.check();
  await key.fill('unsaved-key');
  await url.fill('http://[fc00::]:8001/v1');
  await expect(toggle).not.toBeChecked();
  await expect(key).toHaveValue('');
  await toggle.check();
  await key.fill('fixture-key-8899');
  await save.click();
  await expect(key).toHaveValue('');
  await expect(vllm).toContainText('8899');
  await expect(vllm).toContainText('[fc00::]:8001');
  await page.getByTestId('provider-btn-local-magpie').click();
  await expect(toggle).not.toBeChecked();
  await vllm.click();
  await expect(url).toHaveValue('http://[fc00::]:8001/v1');
  await expect(toggle).toBeChecked();
  await url.fill('https://service.example/v1');
  await expect(toggle).toBeDisabled();
  await expect(toggle).not.toBeChecked();
  await save.click();
  await expect(vllm).toContainText('service.example');
});

test('keeps the desk and settings clear of the macOS traffic lights, with an obvious way back', async ({ page }) => {
  // The fixture client is loaded only outside Tauri, so turn the overlay flag on once it is requested.
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  await page.route('**/core/fixture-client.ts*', async (route) => {
    await page.evaluate(() => { Object.assign(window, { __TAURI__: {} }); });
    await route.continue();
  });
  // Text and controls drawn inside the lights' corner (x=12..72px, y=12..28px, plus breathing room).
  const inLights = (selector: string) => page.locator(selector).evaluate((root) => {
    const hit = (r: DOMRect) => r.width > 0 && r.height > 0 && r.left < 78 && r.top < 34;
    const found: string[] = [];
    for (const el of root.querySelectorAll('button, svg')) if (hit(el.getBoundingClientRect())) found.push(el.outerHTML.slice(0, 80));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      if ([...range.getClientRects()].some(hit)) found.push(walker.currentNode.textContent ?? '');
    }
    return found;
  });

  for (const viewport of [{ width: 1280, height: 840 }, { width: 960, height: 640 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.getByTestId('macos-traffic-light-clearance')).toBeVisible();
    expect(await inLights('.sv-desk-shell')).toEqual([]);

    await page.getByTestId('open-settings-btn').click();
    const dialog = page.getByTestId('settings-dialog');
    await expect(dialog.getByRole('heading', { level: 1 })).toBeFocused();
    expect(await inLights('[data-testid="settings-dialog"]')).toEqual([]);

    // The way back leads the rail as a labelled, full-width control.
    const back = dialog.getByRole('button', { name: '返回', exact: true });
    const box = (await back.boundingBox())!;
    expect(box.x).toBeLessThan(24);
    expect(box.width).toBeGreaterThan(180);
    expect(box.height).toBeGreaterThanOrEqual(32);

    // Every provider keeps its editor in view, the last one included.
    await dialog.getByTestId('provider-btn-vllm').click();
    await expect(dialog.getByTestId('provider-base-url')).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByTestId('keychain-save-btn')).toBeInViewport({ ratio: 1 });

    // An unsaved key survives a look at the other section, and is gone after going back.
    const key = dialog.getByTestId('keychain-apikey-input');
    await key.fill('unsaved');
    await dialog.getByTestId('settings-section-display').click();
    await expect(key).toBeHidden();
    await expect(dialog.getByTestId('settings-theme-system')).toBeVisible();
    await dialog.getByTestId('settings-section-keys').click();
    await expect(key).toHaveValue('unsaved');
    await back.click();
    await expect(dialog).toBeHidden();
    await expect(key).toHaveValue('');
  }
});
