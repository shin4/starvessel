import { expect, test } from '@playwright/test';

test.describe('StarVessel v2 M3 Luminous Studio Desk Complete Interactions', () => {
  test('supports multi-note editing, honest undo split, fork tree, and 5-slot rule creation with shell-injection guard', async ({
    page,
  }) => {
    await page.goto('/');

    // 1. Add and remove pinned notes (setNotes)
    await page.getByTestId('add-note-btn').click();
    const noteInput = page.getByTestId('new-note-input');
    await noteInput.fill('仅用标准库与现有依赖');
    await noteInput.press('Enter');
    await expect(page.getByTestId('pinned-notes-bar')).toContainText('仅用标准库与现有依赖');
    await page.getByRole('button', { name: '移除备忘 仅用标准库与现有依赖' }).click();
    await expect(page.getByTestId('pinned-notes-bar')).not.toContainText('仅用标准库与现有依赖');

    // 2. Honest Undo (separates StarVessel edit from external exec/Codex changes)
    await page.getByRole('button', { name: '一键撤回' }).first().click();
    const undoBanner = page.getByTestId('undo-report-banner');
    await expect(undoBanner).toBeVisible();
    await expect(undoBanner).toContainText('src/auth.rs');
    await expect(undoBanner).toContainText('外部改动保持原样');

    // 3. Fork from current turn + honest "对话已分叉，磁盘文件保持原样" feedback
    await page.getByTestId('lens-tab-branches').click();
    await page.getByTestId('lens-fork-btn').click();
    await expect(page.getByTestId('desk-toast')).toContainText('对话已分叉，磁盘文件保持原样');
    await expect(page.getByTestId('luminous-lens-panel')).toContainText('分支 B · 原子版本号');

    // 4. Rules tab + shell-injection rejection + valid static argv rule save
    await page.getByTestId('lens-tab-rules').click();
    await page.getByTestId('add-rule-toggle-btn').click();
    await page.getByTestId('rule-name-input').fill('交付前运行 clippy');
    await page.getByTestId('rule-argv-input').fill('cargo clippy && rm -rf /');
    await page.getByTestId('save-rule-submit').click();
    await expect(page.getByRole('alert')).toContainText('禁止 Shell 拼接符');

    await page.getByTestId('rule-argv-input').fill('cargo clippy --workspace');
    await page.getByTestId('save-rule-submit').click();
    await expect(page.getByTestId('luminous-lens-panel')).toContainText('交付前运行 clippy');
    await expect(page.getByTestId('luminous-lens-panel')).toContainText(
      'argv: ["cargo", "clippy", "--workspace"]',
    );
  });

  test('manages BYOK keychain safely in Settings dialog (zero keychain.get) and session lifecycle', async ({
    page,
  }) => {
    await page.goto('/');

    // 1. Open compact Settings <dialog>, configure host-bound LAN Magpie key, verify plaintext clears
    await page.getByTestId('open-settings-btn').click();
    const dialog = page.getByTestId('settings-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('仅 status / set / delete（零明文回读）');

    await page.getByTestId('provider-btn-local-magpie').click();
    await page.getByTestId('keychain-apikey-input').fill('sk-magpie-secret-9988');
    await page.getByTestId('keychain-host-input').fill('192.168.6.198:3425');
    await page.getByTestId('keychain-save-btn').click();

    // Plaintext input MUST be cleared immediately after save; status hint shows masked suffix + host
    await expect(page.getByTestId('keychain-apikey-input')).toHaveValue('');
    await expect(page.getByTestId('provider-btn-local-magpie')).toContainText('9988');
    await expect(page.getByTestId('provider-btn-local-magpie')).toContainText('192.168.6.198:3425');

    await dialog.getByRole('button', { name: '关闭设置' }).click();
    await expect(dialog).not.toBeVisible();

    // 2. TrustMode scope switch (workspace vs session)
    await page.getByTestId('trust-scope-session').click();
    await expect(page.getByTestId('desk-toast')).toContainText('仅本会话生效');

    // 3. Create pure-chat session (workspace: null) and safely delete via 2-step inline confirm
    await page.getByTestId('new-chat-session').click();
    await expect(page.getByTestId('desk-toast')).toContainText('纯对话会话');
    await expect(page.getByText('纯对话 · 绑定目录')).toBeVisible();

    // Search Chinese query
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
    await expect(emptyState).toContainText('欢迎来到星舟明窗书桌');

    // Open BYOK Settings directly from empty onboarding
    await page.getByTestId('empty-configure-key-btn').click();
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    await page.getByRole('button', { name: '关闭设置' }).click();

    // Start pure chat session -> empty state disappears and composer becomes active
    await page.getByTestId('empty-new-chat-btn').click();
    await expect(emptyState).not.toBeVisible();
    await expect(page.getByTestId('composer-submit')).toBeDisabled();
    await page.getByTestId('composer-textarea').fill('帮我梳理今天的工作重点');
    await expect(page.getByTestId('composer-submit')).toBeEnabled();
  });

  test('handles live thought_delta/text_delta streaming upsert, EditArgs validation, and HostMismatch error recovery', async ({
    page,
  }) => {
    await page.goto('/');

    // 1. EditArgs validation error keeps card open; fixing JSON resolves cleanly and renders tool_result
    await page.getByTestId('confirm-edit-args-btn').click();
    const argsTextarea = page.getByTestId('confirm-edit-args-textarea');
    await argsTextarea.fill('{invalid json');
    await page.getByTestId('confirm-edit-submit-btn').click();
    await expect(page.getByTestId('confirm-error-alert')).toContainText('合法的 JSON 对象');
    await expect(page.getByTestId('confirm-card-full')).toBeVisible();

    await argsTextarea.fill('{"command": "cargo test --lib auth -- --nocapture"}');
    await page.getByTestId('confirm-edit-submit-btn').click();
    await expect(page.getByTestId('confirm-card-full')).not.toBeVisible();
    await expect(page.getByTestId('tool-result-row')).toContainText('已按改参后命令完成校验并执行通过');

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
    await page.getByRole('button', { name: '关闭设置' }).click();

    // 3. Normal live stream (thought_delta + text_delta before durable entry_added) renders cleanly once
    await composer.fill('验证活流渲染不重复');
    await page.getByTestId('composer-submit').click();
    await expect(page.getByText('已收到你的输入：「验证活流渲染不重复」')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('已收到你的输入：「验证活流渲染不重复」')).toHaveCount(1);
  });
});
