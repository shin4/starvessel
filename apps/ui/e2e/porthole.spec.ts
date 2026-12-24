import { expect, test } from '@playwright/test';

test('an empty Porthole explains its purpose without inventing history', async ({ page }) => {
  await page.goto('/?empty=1');
  await page.getByTestId('toggle-porthole').click();
  const drawer = page.getByTestId('porthole-panel');
  await expect(drawer.getByTestId('empty-porthole')).toContainText('第一条消息');
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveCount(0);
  await expect(drawer).not.toContainText('.jsonl');
  await expect(drawer.getByTestId('turn-steps')).toHaveCount(0);
});

test('follow the turn, inspect earlier input without losing the pending command and locate a folded chat step', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  const drawer = page.getByTestId('porthole-panel');
  const trace = drawer.getByTestId('request-trace');
  const detail = drawer.getByTestId('execution-detail');
  const request = drawer.getByTestId('porthole-request-label');
  const read = trace.getByRole('button', { name: /^读取文件/ });
  const run = trace.getByRole('button', { name: /^运行命令/ });
  await page.getByTestId('toggle-porthole').click();
  await expect(drawer).toContainText('再检查一下刷新失败时');
  await expect(request).toHaveCount(0);
  await expect(read).toContainText('tests/auth_test.rs');
  await expect(run).toContainText('待确认');
  await expect(run).toContainText('每次问我');
  await expect(page.getByTestId('confirm-card-full')).toContainText('无系统沙箱');
  await expect(drawer.getByTestId('context-summary')).toContainText('主要来自 tests/auth_test.rs');
  await expect(detail).toHaveCount(0);
  await run.press('Enter');
  await expect(detail).toContainText('cargo test --lib auth');
  await expect(detail).not.toContainText('星舟执行');
  await expect(page.getByTestId('confirm-card-full')).toBeVisible();
  await run.press('Enter');

  await drawer.getByTestId('toggle-requests').click();
  await expect(request).toHaveText('请求 2 / 2');
  await drawer.getByTestId('toggle-context').click();
  await expect(drawer.getByTestId('request-deltas')).toContainText('read tests/auth_test.rs');
  await expect(drawer.getByTestId('ctx-bucket-conversation')).toBeInViewport();
  await drawer.getByTestId('porthole-prev-request').click();
  await expect(request).toHaveText('请求 1 / 2');
  await expect(drawer.getByTestId('toggle-context')).toContainText('22.6k');
  await expect(drawer.getByTestId('porthole-cache-chip')).toContainText('72%');
  await expect(drawer.getByTestId('model-request')).toContainText('工具结果已带入第 2 次请求');
  await expect(run).toContainText('待确认');
  await drawer.getByTestId('toggle-requests').click();
  await expect(drawer.getByTestId('toggle-context')).toContainText('24.6k');
  await read.click();
  await expect(detail).toContainText('"path": "tests/auth_test.rs"');
  await expect(detail).toContainText('refresh_timeout');
  await expect(detail).toContainText('结果已带入下一次模型请求');
  await detail.getByRole('button', { name: '在对话中定位' }).click();
  const readRow = page.getByTestId('tool-result-row').filter({ hasText: 'refresh_timeout' });
  await expect(readRow).toBeInViewport();
  await drawer.getByTestId('close-porthole-btn').click();

  await page.getByRole('button', { name: /在舷窗中查看 · exec · 并发用例通过/ }).click();
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveText('第 2 轮');
  await expect(detail).toContainText('cargo test --lib auth::concurrent');
  await expect(detail).toContainText('850ms');
  await expect(detail).toContainText('1 passed; 0 failed');
  await expect(detail).toBeInViewport();
  await run.click();
  await expect(detail).toHaveCount(0);
  await expect(page.getByTestId('confirm-card-full')).toBeVisible();
  await drawer.getByTestId('turn-reply').click();
  await expect(page.getByTestId('turn-stream-scroller').getByText(/并发测试通过。16/)).toBeInViewport();
  await drawer.getByRole('button', { name: '回到当前轮' }).click();
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveText('第 3 轮');
  await expect(run).toContainText('待确认');
});

test('the chat turn number opens the whole turn, with no execution details preselected', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '在舷窗中查看第 02 轮' }).click();
  const drawer = page.getByTestId('porthole-panel');
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveText('第 2 轮');
  await expect(drawer.getByTestId('turn-steps')).toContainText('cargo test --lib auth::concurrent');
  await expect(drawer.getByTestId('turn-reply')).toContainText('并发测试通过');
  await expect(drawer.getByTestId('execution-detail')).toHaveCount(0);
  await expect(drawer.getByTestId('model-request')).toHaveCount(0);
  await expect(drawer.getByTestId('context-details')).toHaveCount(0);
  await page.getByRole('button', { name: '在舷窗中查看第 03 轮' }).press('Enter');
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveText('第 3 轮');
  await expect(drawer.getByTestId('turn-steps')).toContainText('待确认');
});

test('rule activity links to its recorded command, separately from configured rules', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('toggle-porthole').click();
  const drawer = page.getByTestId('porthole-panel');
  await drawer.getByTestId('porthole-prev-turn').click();
  await drawer.getByTestId('porthole-prev-turn').click();
  await drawer.getByTestId('porthole-tab-rules').click();
  const rules = drawer.getByTestId('rule-events');
  await rules.locator('summary').click();
  await rules.getByTestId('inspect-execution').click();
  await expect(rules.getByTestId('execution-detail')).toContainText('cargo check --quiet');
  await rules.getByRole('button', { name: /请求 1/ }).click();
  await expect(drawer.getByTestId('porthole-tab-inspect')).toHaveAttribute('aria-selected', 'true');
  await expect(drawer.getByTestId('execution-detail')).toContainText('退出码 0');
  await expect(drawer.getByTestId('execution-detail')).toContainText('cargo check --quiet');
});

for (const fromChat of [false, true]) {
  test('keeps the executed command after the final reply when opened from ' + (fromChat ? 'chat' : 'the top bar'), async ({ page }) => {
    await page.goto('/');
    if (fromChat) await page.getByRole('button', { name: '在舷窗中查看 · exec', exact: true }).click();
    else await page.getByTestId('toggle-porthole').click();
    const drawer = page.getByTestId('porthole-panel');
    const steps = drawer.getByTestId('turn-steps');
    const run = steps.getByRole('button', { name: /^运行命令/ });
    await expect(run).toHaveAttribute('aria-expanded', String(fromChat));
    await page.getByTestId('confirm-approve-btn').click();
    await expect(run).toContainText('成功');
    await expect(steps).toContainText('tests/auth_test.rs');
    await expect(steps).toContainText('cargo test --lib auth');
    await expect(steps).not.toContainText('跳过');
    await expect(drawer.getByTestId('turn-reply')).toContainText('8 个用例全部通过');
    await expect(drawer.getByTestId('toggle-requests')).toContainText('3 次');
    await expect(drawer.getByTestId('context-summary')).toContainText('命令结果');
    if (!fromChat) await run.click();
    await expect(drawer.getByTestId('execution-detail')).toContainText('8 passed; 0 failed');
    await expect(drawer.getByTestId('execution-detail')).toContainText('星舟执行');
  });
}

test('keep the proposed and approved command separate, including long unbroken arguments', async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.goto('/');
  const command = 'cargo test --lib auth -- ' + 'concurrent_'.repeat(30);
  await page.getByTestId('confirm-edit-args-btn').click();
  await page.getByTestId('confirm-edit-args-textarea').fill(JSON.stringify({ command }));
  await page.getByTestId('confirm-edit-submit-btn').click();
  await page.getByTestId('toggle-porthole').click();
  const drawer = page.getByTestId('porthole-panel');
  const run = drawer.getByRole('button', { name: /^运行命令/ });
  await expect(run).toContainText('已改参');
  await expect(run).toContainText(command);
  await expect(drawer.getByTestId('turn-reply')).toContainText('8 个用例全部通过');
  await run.click();
  const detail = drawer.getByTestId('execution-detail');
  await expect(detail.getByText('cargo test --lib auth', { exact: true })).toBeVisible();
  await expect(detail.getByText(command, { exact: true })).toBeVisible();
  await expect(detail).toContainText('8 passed');
  expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await run.click();
  await expect(detail).toHaveCount(0);
  await drawer.getByTestId('toggle-context').click();
  await expect(drawer.getByTestId('request-deltas')).toContainText('concurrent_');
});

test('an actual skip keeps the reason, and chat-only replies do not imply a skipped step', async ({ page }) => {
  await page.goto('/');
  const confirm = page.getByTestId('confirm-card-full');
  await confirm.getByRole('button', { name: '跳过', exact: true }).click();
  await confirm.getByRole('textbox', { name: '跳过原因' }).fill('只看代码');
  await confirm.getByRole('button', { name: '确认跳过', exact: true }).click();
  await page.getByTestId('toggle-porthole').click();
  const trace = page.getByTestId('request-trace');
  const run = trace.getByRole('button', { name: /^运行命令/ });
  await expect(run).toContainText('已跳过');
  await expect(page.getByTestId('loop-kinetic-stage')).toContainText('已结束');
  await expect(page.getByTestId('loop-kinetic-stage')).not.toContainText('已完成');
  await expect(page.getByTestId('turn-reply')).toContainText('尚未验证');
  await run.click();
  const detail = trace.getByTestId('execution-detail');
  await expect(detail).not.toContainText('星舟执行');
  await expect(detail).toContainText('模型原提议');
  await expect(detail).toContainText('cargo test --lib auth');
  await expect(detail).toContainText('只看代码');
  await expect(detail).toContainText('已告知模型这一步被跳过');
  await expect(detail).not.toContainText('执行结果');
  await page.getByRole('button', { name: /^梳理 Rust Sans-I\/O/ }).click();
  await expect(page.getByTestId('turn-reply')).toContainText('模型直接答复');
  await expect(page.getByTestId('porthole-panel')).not.toContainText('跳过');
  await expect(page.getByTestId('execution-detail')).toHaveCount(0);
});
