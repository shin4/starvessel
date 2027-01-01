import { expect, test } from '@playwright/test';

test('an empty Porthole teaches how to read it without inventing history', async ({ page }) => {
  await page.goto('/?empty=1');
  await page.getByTestId('toggle-porthole').click();
  const drawer = page.getByTestId('porthole-panel');
  await expect(drawer.getByTestId('empty-porthole')).toContainText('第一条消息');
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveCount(0);
  await expect(drawer).not.toContainText('.jsonl');
  await expect(drawer.getByTestId('turn-steps')).toHaveCount(0);
});

test('follow the round trip, look back at an earlier request and locate a folded chat step', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  const drawer = page.getByTestId('porthole-panel');
  const steps = drawer.getByTestId('turn-steps');
  const detail = drawer.getByTestId('execution-detail');
  const context = drawer.getByTestId('request-context');
  const requests = steps.getByTestId('model-request');
  const read = steps.getByRole('button', { name: /^星舟 ?读取/ });
  const ask = steps.getByRole('button', { name: /^你 ?是否运行/ });
  await page.getByTestId('toggle-porthole').click();
  await expect(drawer).toContainText('再检查一下刷新失败时');
  await expect(requests).toHaveCount(2);
  await expect(requests.first()).toContainText('请求 1');
  await expect(read).toContainText('tests/auth_test.rs');
  await expect(ask).toContainText('cargo test --lib auth');
  await expect(ask).toContainText('在输入框上方确认');
  await expect(drawer.getByTestId('loop-kinetic-stage')).toContainText('待确认');
  await expect(page.getByTestId('confirm-card-full')).toContainText('无系统沙箱');
  await expect(detail).toHaveCount(0);

  // The newest request is selected. Picking another one only changes the lower half.
  await expect(context).toContainText('请求 2 的上下文');
  await expect(context).toContainText('24.6k / 128k');
  await expect(drawer.getByTestId('ctx-bucket-files_and_tools')).toContainText('+1.9k');
  await expect(drawer.getByTestId('ctx-bucket-conversation')).toBeInViewport();
  await requests.first().getByRole('button', { name: /^请求 1/ }).press('Enter');
  await expect(context).toContainText('请求 1 的上下文');
  await expect(context).toContainText('22.6k / 128k');
  await expect(context).toContainText('复用 16.4k');
  await expect(ask).toBeVisible();
  await expect(page.getByTestId('confirm-card-full')).toBeVisible();

  await read.click();
  await expect(detail).toContainText('refresh_timeout');
  await expect(detail).toContainText('已带入请求 2');
  await detail.getByRole('button', { name: '在对话中定位' }).click();
  const readRow = page.getByTestId('tool-result-row').filter({ hasText: 'refresh_timeout' });
  await expect(readRow).toBeInViewport();
  await drawer.getByTestId('close-porthole-btn').click();

  await page.getByRole('button', { name: /在舷窗中查看 · exec · 并发用例通过/ }).click();
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveText('02');
  const run = steps.getByRole('button', { name: /^星舟 ?运行/ });
  await expect(run).toHaveAttribute('aria-expanded', 'true');
  await expect(run).toBeFocused();
  await expect(run).toContainText('cargo test --lib auth::concurrent');
  await expect(run).toContainText('850ms');
  await expect(detail).toContainText('1 passed; 0 failed');
  await expect(detail).toBeInViewport();
  await run.click();
  await expect(detail).toHaveCount(0);
  await expect(page.getByTestId('confirm-card-full')).toBeVisible();
  await steps.getByRole('button', { name: /并发测试通过/ }).click();
  await detail.getByRole('button', { name: '在对话中定位' }).click();
  await expect(page.getByTestId('turn-stream-scroller').getByText(/并发测试通过。16/)).toBeInViewport();
  await drawer.getByRole('button', { name: '回到当前轮' }).click();
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveText('03');
  await expect(ask).toBeVisible();
});

test('the return line leaves from the result and ends at the bar it went into', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByTestId('toggle-porthole').click();
  const [from, to] = await page.getByTestId('model-request').all();
  const box = async (locator: typeof from) => (await locator.boundingBox())!;
  const mark = await box(from.getByRole('img', { name: '已完成' }));
  const line = await box(to.getByTestId('return-line'));
  const parts = await to.locator('.sv-bar > span').all();
  const end = await box(parts.at(-1)!);
  const above = await box(from);
  const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  near(line.x + line.width - 0.5, mark.x + mark.width / 2);
  near(line.y, above.y + above.height);
  near(line.y + line.height - 0.5, end.y + end.height / 2);
  near(line.x, end.x + end.width + 8);
});

test('the chat turn number opens the whole turn, with no execution details preselected', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '在舷窗中查看第 02 轮' }).click();
  const drawer = page.getByTestId('porthole-panel');
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveText('02');
  await expect(drawer.getByTestId('turn-steps')).toContainText('cargo test --lib auth::concurrent');
  await expect(drawer.getByTestId('turn-steps')).toContainText('并发测试通过');
  await expect(drawer.getByTestId('execution-detail')).toHaveCount(0);
  await expect(drawer.getByTestId('request-context')).toContainText('请求 2 的上下文');
  await page.getByRole('button', { name: '在舷窗中查看第 03 轮' }).press('Enter');
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveText('03');
  await expect(drawer.getByTestId('turn-steps')).toContainText('是否运行');
});

test('a rule links to its last recorded run', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('toggle-porthole').click();
  const drawer = page.getByTestId('porthole-panel');
  await drawer.getByTestId('porthole-tab-rules').click();
  await drawer.getByTestId('rule-slot-before_stop').getByRole('button', { name: '第 1 轮运行过，退出码 0' }).click();
  await expect(drawer.getByTestId('porthole-tab-inspect')).toHaveAttribute('aria-selected', 'true');
  await expect(drawer.getByTestId('porthole-turn-label')).toHaveText('01');
  await expect(drawer.getByRole('button', { name: /^规则 ?交付前检查/ })).toContainText('cargo check --quiet');
  await expect(drawer.getByTestId('execution-detail')).toContainText('退出码 0');
});

for (const fromChat of [false, true]) {
  test('keeps the executed command after the final reply when opened from ' + (fromChat ? 'chat' : 'the top bar'), async ({ page }) => {
    await page.goto('/');
    if (fromChat) await page.getByRole('button', { name: '在舷窗中查看 · exec', exact: true }).click();
    else await page.getByTestId('toggle-porthole').click();
    const drawer = page.getByTestId('porthole-panel');
    const steps = drawer.getByTestId('turn-steps');
    await expect(steps.getByRole('button', { name: /^你 ?是否运行/ })).toHaveAttribute('aria-expanded', String(fromChat));
    await page.getByTestId('confirm-approve-btn').click();
    const run = steps.getByRole('button', { name: /^星舟 ?运行/ });
    await expect(run).toContainText('910ms');
    await expect(steps).toContainText('tests/auth_test.rs');
    await expect(steps).not.toContainText('跳过');
    await expect(steps.getByTestId('model-request')).toHaveCount(3);
    await expect(steps.getByTestId('model-request').last()).toContainText('8 个用例全部通过');
    await expect(drawer.getByTestId('request-context')).toContainText('请求 3 的上下文');
    if (!fromChat) await run.click();
    await expect(drawer.getByTestId('execution-detail')).toContainText('8 passed; 0 failed');
    await expect(drawer.getByTestId('execution-detail')).toContainText('已带入请求 3');
  });
}

test('opening a completed turn brings the selected request into view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.goto('/');
  await page.getByTestId('confirm-approve-btn').click();
  await expect(page.getByTestId('turn-stream-scroller')).toContainText('8 个用例全部通过');
  await page.getByTestId('toggle-porthole').click();
  const last = page.getByTestId('model-request').last();
  await expect(last).toHaveAttribute('data-selected', 'true');
  await expect(last).toBeInViewport({ ratio: 1 });
});

test('keep the proposed and approved command separate, including long unbroken arguments', async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.goto('/');
  const command = 'cargo test --lib auth -- ' + 'concurrent_'.repeat(30);
  await page.getByTestId('confirm-edit-args-btn').click();
  await page.getByTestId('confirm-edit-args-textarea').fill(JSON.stringify({ command }));
  await page.getByTestId('confirm-edit-submit-btn').click();
  await page.getByTestId('toggle-porthole').click();
  const drawer = page.getByTestId('porthole-panel');
  const steps = drawer.getByTestId('turn-steps');
  const run = steps.getByRole('button', { name: /^星舟 ?运行/ });
  await expect(steps).toContainText('改了参数原提议 cargo test --lib auth');
  await expect(run).toContainText(command);
  await expect(steps).toContainText('8 个用例全部通过');
  const closed = (await run.boundingBox())!.height;
  await run.click();
  expect((await run.boundingBox())!.height).toBeGreaterThan(closed);
  await expect(drawer.getByTestId('execution-detail')).toContainText('8 passed');
  for (const node of [drawer, drawer.getByTestId('loop-kinetic-stage'), run]) {
    expect(await node.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await run.click();
  await expect(drawer.getByTestId('execution-detail')).toHaveCount(0);
  await drawer.getByTestId('ctx-bucket-files_and_tools').click();
  await expect(drawer.getByTestId('ctx-bucket-detail-files_and_tools')).toContainText('concurrent_');
});

test('an actual skip keeps the reason, and chat-only replies do not imply a skipped step', async ({ page }) => {
  await page.goto('/');
  const confirm = page.getByTestId('confirm-card-full');
  await confirm.getByRole('button', { name: '跳过', exact: true }).click();
  await confirm.getByRole('textbox', { name: '跳过原因' }).fill('只看代码');
  await confirm.getByRole('button', { name: '确认跳过', exact: true }).click();
  await page.getByTestId('toggle-porthole').click();
  const steps = page.getByTestId('turn-steps');
  const skip = steps.getByRole('button', { name: /^你 ?跳过/ });
  await expect(skip).toContainText('cargo test --lib auth');
  await expect(skip).toContainText('只看代码');
  await expect(steps.getByRole('button', { name: /^星舟 ?运行/ })).toHaveCount(0);
  await expect(page.getByTestId('loop-kinetic-stage')).toContainText('已结束');
  await expect(steps).toContainText('尚未验证');
  await skip.click();
  await expect(steps.getByTestId('execution-detail')).toContainText('已带入请求 3');
  await page.getByRole('button', { name: /^梳理 Rust Sans-I\/O/ }).click();
  await expect(steps.getByTestId('model-request')).toHaveCount(1);
  await expect(page.getByTestId('porthole-panel')).not.toContainText('跳过');
  await expect(page.getByTestId('execution-detail')).toHaveCount(0);
});
