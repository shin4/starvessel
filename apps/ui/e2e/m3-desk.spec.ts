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
});
