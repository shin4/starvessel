import { expect, test } from '@playwright/test';

test.describe('StarVessel v2 M3 Luminous Studio Desk Complete Interactions', () => {
  test('supports multi-note editing, honest undo split, fork tree, and 5-slot rule creation with shell-injection guard', async ({
    page,
  }) => {
    await page.goto('/');

    // 1. Verify 「让 AI 记住」 principle popover (WCAG 1.4.13 hoverable + Escape dismissible + clickable bar toggletip)
    const notesBtn = page.getByTestId('composer-notes-btn');
    await expect(notesBtn).toContainText('让 AI 记住');
    await expect(notesBtn).not.toHaveAttribute('title');

    const composerTip = page.getByTestId('remember-composer-popover');
    await expect(composerTip).not.toBeVisible();
    await notesBtn.hover();
    await expect(composerTip).toBeVisible();
    await expect(composerTip).toContainText('让 AI 记住 · 原理与实现');
    await expect(composerTip).toContainText('锚定追加在消息流尾部');
    await expect(composerTip).toContainText('KV Cache');

    // WCAG 1.4.13 Hoverable: pointer can move over the popover card without it disappearing
    await composerTip.hover();
    await page.waitForTimeout(300);
    await expect(composerTip).toBeVisible();

    // WCAG 1.4.13 Dismissible: Escape closes without moving pointer
    await page.keyboard.press('Escape');
    await expect(composerTip).not.toBeVisible();

    // Pinned bar title button opens anchored principle popover on click & dismisses on Escape
    await expect(page.getByTestId('pinned-notes-bar')).toContainText('让 AI 记住：');
    const barTitleBtn = page.getByTestId('pinned-notes-title-btn');
    const barTip = page.getByTestId('remember-bar-popover');
    await barTitleBtn.click();
    await expect(barTip).toBeVisible();
    await expect(barTitleBtn).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(barTip).not.toBeVisible();
    await expect(barTitleBtn).toHaveAttribute('aria-expanded', 'false');

    // Add and remove pinned notes (setNotes)
    await page.getByTestId('add-note-btn').click();
    const noteInput = page.getByTestId('new-note-input');
    await noteInput.fill('仅用标准库与现有依赖');
    await noteInput.press('Enter');
    await expect(page.getByTestId('pinned-notes-bar')).toContainText('仅用标准库与现有依赖');
    await page.getByRole('button', { name: '移除要求 仅用标准库与现有依赖' }).click();
    await expect(page.getByTestId('pinned-notes-bar')).not.toContainText('仅用标准库与现有依赖');

    // 2. Honest Undo (separates StarVessel edit from external exec/Codex changes)
    await page.getByRole('button', { name: '撤回' }).first().click();
    const undoBanner = page.getByTestId('undo-report-banner');
    await expect(undoBanner).toBeVisible();
    await expect(undoBanner).toContainText('已撤回（仅还原 .undo 备份）');
    await expect(undoBanner).toContainText('src/auth.rs');
    await expect(undoBanner).toContainText('外部改动保持原样');

    // 3. Fork from current turn + honest "对话已分叉，磁盘文件保持原样" feedback
    //    (the Lens rests as the 156px context ruler; open it first)
    await page.getByTestId('toggle-luminous-lens').click();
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
    await expect(page.getByTestId('luminous-lens-panel')).toContainText('cargo clippy --workspace');
    await expect(page.getByTestId('luminous-lens-panel')).not.toContainText('argv: [');
  });

  test('renders quiet redesigned chrome, native trust popover, shortcut toggletip, 4-step pipeline, and lean Settings dialog', async ({
    page,
  }) => {
    await page.goto('/');

    // 1. Noise reduction: M0-1 button removed from LeftRail; TopBar is single 48px row
    await expect(page.getByTestId('toggle-spike-panel')).toHaveCount(0);
    const topbarHeight = await page.locator('header').boundingBox();
    expect(topbarHeight?.height).toBeCloseTo(48, 2);

    // M0-1 remains reachable via Command Palette
    await page.getByTestId('open-command-palette').click();
    await expect(page.getByText('打开 M0-1 技术门禁验证台')).toBeVisible();
    await page.keyboard.press('Escape');

    // 2. Composer `?` toggletip opens and light-dismisses on Escape (Chromium + WebKit Safari fallback)
    const helpBtn = page.getByTestId('composer-help-btn');
    const helpPop = page.getByTestId('composer-help-popover');
    await expect(helpPop).not.toBeVisible();
    await helpBtn.click();
    await expect(helpPop).toBeVisible();
    await expect(helpPop).toContainText('Shift+Enter');
    await page.keyboard.press('Escape');
    await expect(helpPop).not.toBeVisible();

    // Idle composer hides FollowUp button (`排队`)
    await expect(page.getByTestId('composer-followup-btn')).toHaveCount(0);

    // 3. Avant-Garde Closed-Loop Kinetic Stage: quiet 4-pip bar, click play/stop, node freeze <-> ledger link, hatched tape, hairline drill-down
    //    The desk is quiet by default: only the context ruler shows until the Lens is opened.
    const gauge = page.getByTestId('context-gauge');
    await expect(gauge).toBeVisible();
    await expect(gauge).toContainText('24.6k');
    await expect(gauge).toContainText('待确认');
    await expect(page.getByTestId('luminous-lens-panel')).toHaveCount(0);
    await page.getByTestId('toggle-luminous-lens').click();
    await expect(gauge).toHaveCount(0);

    const stage = page.getByTestId('loop-kinetic-stage');
    await expect(stage).toBeVisible();
    await expect(stage).toHaveAttribute('data-active-beat', 'settled');
    await expect(page.getByTestId('kinetic-caption')).toHaveCount(0);
    await expect(page.getByTestId('compact-pips')).toBeVisible();
    await expect(stage).not.toContainText('点节点定格');

    const playBtn = page.getByTestId('kinetic-play-btn');
    await expect(playBtn).toContainText('演示');
    await expect(playBtn).not.toHaveAttribute('aria-pressed');
    await playBtn.click();
    await expect(playBtn).toContainText('停止');
    await expect(stage).toHaveAttribute('data-active-beat', '1');
    await expect(page.getByTestId('lens-turn-status')).toContainText('演示 1/4');
    await playBtn.click();
    await expect(playBtn).toContainText('演示');
    await expect(stage).toHaveAttribute('data-active-beat', 'settled');

    // Click node 03 to freeze inspection and verify cross-highlight on Swiss ledger 03 文件与工具
    await page.getByTestId('loop-node-tools').click();
    await expect(stage).toHaveAttribute('data-active-beat', '3');
    await expect(page.getByTestId('ctx-bucket-files_and_tools')).toHaveAttribute('data-focused', 'true');

    // Hatched cache tape + quiet cache stat + tail-pin popover + borderless hairline drill-down
    await expect(page.getByTestId('cache-tape-strip')).toBeVisible();
    await expect(page.getByTestId('tape-cached-seg')).toBeVisible();
    await expect(page.getByTestId('lens-cache-chip')).toContainText('78% 缓存');
    await expect(page.getByTestId('lens-cache-chip')).not.toContainText('前置字节零重算');
    await page.getByTestId('compact-tail-pin-btn').click();
    await expect(page.getByTestId('remember-compact-popover')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('remember-compact-popover')).not.toBeVisible();
    await expect(page.getByTestId('ctx-bucket-detail-conversation')).toHaveCount(0);
    await page.getByTestId('ctx-bucket-conversation').click();
    await expect(page.getByTestId('ctx-bucket-detail-conversation')).toBeVisible();

    // 4. Simplified Settings <dialog>: zero verbose Keychain essay, zero keychain.get(), immediate plaintext clear
    await page.getByTestId('open-settings-btn').click();
    const dialog = page.getByTestId('settings-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('仅存系统钥匙串 · 零明文回读');
    await expect(dialog).not.toContainText('macOS Keychain 按代码签名身份实施条目级访问控制');

    await page.getByTestId('provider-btn-local-magpie').click();
    await page.getByTestId('keychain-apikey-input').fill('sk-magpie-secret-9988');
    await page.getByTestId('keychain-host-input').fill('192.0.2.10:3425');
    await page.getByTestId('keychain-save-btn').click();

    await expect(page.getByTestId('keychain-apikey-input')).toHaveValue('');
    await expect(page.getByTestId('provider-btn-local-magpie')).toContainText('9988');
    await expect(page.getByTestId('provider-btn-local-magpie')).toContainText('192.0.2.10:3425');

    await dialog.getByRole('button', { name: '关闭设置' }).click();
    await expect(dialog).not.toBeVisible();

    // 5. Native popover="auto" TrustMode & scope switcher in LeftRail 1-row footer
    const trustTrigger = page.getByTestId('trust-popover-trigger');
    const trustPopover = page.getByTestId('trust-popover');
    await expect(trustPopover).not.toBeVisible();
    await trustTrigger.click();
    await expect(trustPopover).toBeVisible();
    await page.getByTestId('trust-scope-session').click();
    await expect(page.getByTestId('desk-toast')).toContainText('仅本会话生效');
    await page.getByTestId('trust-mode-ask').click();
    await expect(trustPopover).not.toBeVisible();
    await expect(trustTrigger).toContainText('每次问我');

    // 6. Quiet LeftRail wordmark ("星舟", no SESSIONS kicker) + pure-chat session ("+ 绑定目录") + search
    const leftRail = page.getByRole('navigation', { name: '会话侧栏' });
    await expect(leftRail).toContainText('星舟');
    await expect(leftRail).not.toContainText('STARVESSEL');
    await expect(leftRail).not.toContainText('SESSIONS');

    await page.getByTestId('new-chat-session').click();
    await expect(page.getByTestId('desk-toast')).toContainText('纯对话会话');
    await expect(page.getByRole('button', { name: '+ 绑定目录' })).toBeVisible();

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
    await expect(emptyState).toContainText('星舟');
    await expect(emptyState).toContainText('本地明窗工作台');
    await expect(emptyState).not.toContainText('100% 本地优先 BYOK');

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

  test('expands Luminous Lens to the ultra-quiet Fullscreen Observatory (64/36, single-view inspector, pips, 5-slot Kanban) and exits via Esc', async ({
    page,
  }) => {
    await page.goto('/');

    // Open the Lens from the context ruler, then expand 348px sidebar -> Fullscreen Observatory
    await page.getByTestId('toggle-luminous-lens').click();
    await page.getByTestId('lens-expand-btn').click();
    const lens = page.getByTestId('luminous-lens-panel');
    await expect(lens).toHaveAttribute('data-expanded', 'true');
    await expect(page.getByTestId('fs-context-observatory')).toBeVisible();
    await expect(page.getByTestId('fs-pips')).toBeVisible();
    await expect(page.getByTestId('cross-turn-cache-trend')).toBeVisible();

    // Ultra-quiet: no narration paragraph, no text scrubber, zero text inside the tape
    await expect(page.getByTestId('kinetic-caption')).toHaveCount(0);
    await expect(page.getByTestId('fs-scrubber')).toHaveCount(0);
    await expect(page.getByTestId('cache-tape-strip')).toHaveText('');

    // Cross-turn navigation via T01 button & ArrowRight
    await page.getByTestId('fs-turn-btn-1').click();
    await expect(page.getByTestId('fs-turn-btn-1')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('fs-turn-btn-2')).toHaveAttribute('aria-pressed', 'true');

    // Compact ▶ 演示 / ■ 停止 pill (label toggles, so no aria-pressed) drives the 4 pips
    const playBtn = page.getByTestId('kinetic-play-btn');
    await expect(playBtn).not.toHaveAttribute('aria-pressed');
    await playBtn.click();
    await expect(playBtn).toContainText('停止');
    await expect(page.getByTestId('fs-pip-1')).toHaveAttribute('data-state', 'active');
    await playBtn.click();
    await expect(playBtn).toContainText('演示');

    // Clicking a pip freezes that beat; node 03 → inspector syncs to 执行
    await page.getByTestId('fs-pip-3').click();
    await expect(page.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', '3');
    const inspector = page.getByTestId('fs-live-inspector');
    await expect(inspector).toHaveAttribute('data-view', 'exec');

    // Bucket 规则与记住 → single 记住 view with cache placement (one view at a time)
    await page.getByTestId('fs-bucket-rules_and_notes').click();
    await expect(inspector).toHaveAttribute('data-view', 'notes');
    await expect(inspector).toContainText('让 AI 记住');
    await expect(inspector).toContainText('0 缓存击穿');
    await expect(page.getByTestId('fs-jsonl-tail')).toHaveCount(0);

    // Manual sub-pill switching is free
    await page.getByTestId('fs-view-jsonl').click();
    await expect(inspector).toHaveAttribute('data-view', 'jsonl');
    await expect(page.getByTestId('fs-jsonl-tail')).toBeVisible();
    await expect(inspector).toContainText('手动');

    // APG tablist keys: ←/→ rove sub-pills (wrapping) without switching turns
    await page.getByTestId('fs-view-jsonl').focus();
    await page.keyboard.press('ArrowRight');
    await expect(inspector).toHaveAttribute('data-view', 'exec');
    await expect(page.getByTestId('fs-view-exec')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(inspector).toHaveAttribute('data-view', 'jsonl');
    await expect(page.getByTestId('fs-turn-btn-2')).toHaveAttribute('aria-pressed', 'true');
    await expect(inspector.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'sv-fs-view-tab-jsonl');

    // Tape tail-pin trigger reveals the anchored 让 AI 记住 principle popover; Esc dismisses it only
    await page.getByTestId('fs-tail-pin-btn').click();
    await expect(page.getByTestId('remember-fs-popover')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('remember-fs-popover')).not.toBeVisible();
    await expect(lens).toHaveAttribute('data-expanded', 'true');

    // Switch to quiet Tab 3 5-slot Kanban: shell-injection guard + static argv save
    await page.getByTestId('lens-tab-rules').click();
    await expect(page.getByTestId('fs-rules-kanban')).toBeVisible();
    await expect(page.getByTestId('kanban-slot-before_prompt')).toBeVisible();
    await expect(page.getByTestId('kanban-slot-before_stop')).toBeVisible();

    await page.getByTestId('kanban-add-rule-before_stop').click();
    await page.getByTestId('rule-name-input').fill('看板新增 fmt 校验');
    await page.getByTestId('rule-action-select').selectOption('run');
    await page.getByTestId('rule-argv-input').fill('cargo fmt && rm -rf /');
    await page.getByTestId('save-rule-submit').click();
    await expect(page.getByTestId('create-rule-form')).toContainText('禁止 Shell 拼接符');
    await page.getByTestId('rule-argv-input').fill('cargo fmt --check');
    await page.getByTestId('save-rule-submit').click();
    await expect(page.getByTestId('kanban-slot-before_stop')).toContainText('看板新增 fmt 校验');

    // Press Escape -> smoothly collapses back to 348px sidebar & 3-column desk
    await page.locator('body').click({ position: { x: 5, y: 600 } });
    await page.keyboard.press('Escape');
    await expect(lens).toHaveAttribute('data-expanded', 'false');
    await expect(page.getByTestId('composer-textarea')).toBeVisible();
  });
});
