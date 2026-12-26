import { expect, test, type Page } from '@playwright/test';
import type { SessionEntry, StreamDelta } from '../src/core/bindings';

function history(length: number): SessionEntry[] {
  return Array.from({ length }, (_, i) => ({
    id: 'r' + i, parent: i ? 'r' + (i - 1) : null, ts: i,
    type: i % 2 ? 'assistant' : 'user', text: '[row' + i + '] hello',
  }));
}

// Feed the normal desk deterministic offline history without a production test API.
async function desk(page: Page, entries: SessionEntry[]) {
  await page.route('**/src/core/create-client.ts*', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      import { createFixtureClient } from '/src/core/fixture-client.ts';
      export async function createAppCoreClient() {
        const client = createFixtureClient({ emptyInitial: true });
        await client.createSession();
        client.openSession = async () => ${JSON.stringify(entries)};
        client.subscribe = async (sessionId, _, receive) => {
          window.sendDelta = delta => receive({ kind: 'delta', sessionId, delta });
          return () => {};
        };
        return client;
      }`,
  }));
  await page.goto('/');
  const root = page.getByTestId('turn-stream-scroller');
  const row = (i: number) => root.locator('[data-entry-id="r' + i + '"]');
  const gap = () => root.evaluate(s => s.scrollHeight - s.clientHeight - s.scrollTop);
  const send = (...deltas: StreamDelta[]) => page.evaluate(batch => {
    const { sendDelta } = window as typeof window & { sendDelta: (d: StreamDelta) => void };
    batch.forEach(sendDelta);
  }, deltas);
  await expect(row(entries.length - 1)).toBeInViewport();
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  await expect.poll(gap).toBeLessThanOrEqual(1);
  return { root, row, gap, send };
}

test('small wheel steps interrupt a stream, then returning to the tail resumes follow', async ({ page }) => {
  const { root, row, send, gap } = await desk(page, history(119));
  const append = (chunk: string) => send({ kind: 'text_delta', entryId: 'r119', chunk });
  await append('reply');
  await expect(row(119)).toBeInViewport();
  await root.hover();
  for (let i = 1; i <= 6; i++) {
    await page.mouse.wheel(0, -20);
    await expect.poll(gap).toBeGreaterThanOrEqual(i * 20 - 1);
    await append('x');
    await expect(row(119)).toContainText('reply' + 'x'.repeat(i));
  }
  const top = await root.evaluate(s => s.scrollTop);
  const paragraph = '\n\n' + 'long line '.repeat(120);
  await append(paragraph);
  await expect(row(119)).toContainText('long line');
  expect(await root.evaluate(s => s.scrollTop)).toBeCloseTo(top, 0);
  await page.getByTestId('scroll-to-bottom-btn').click();
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await append('\n\nfinal');
  await expect(row(119)).toContainText('final');
  await expect.poll(gap).toBeLessThanOrEqual(1);
  // Removing the generating marker and appending the next row can clamp
  // scrollTop temporarily. This is not an upward movement by the reader.
  await send(
    { kind: 'entry_added', entry: { id: 'r119', parent: 'r118', ts: 119, type: 'assistant',
      text: 'replyxxxxxx' + paragraph + '\n\nfinal' } },
    { kind: 'stream_done', entryId: 'r119' },
    { kind: 'entry_added', entry: { id: 'r120', parent: 'r119', ts: 120, type: 'user', text: 'next' } },
  );
  await expect(row(120)).toBeInViewport();
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('scroll-to-bottom-btn')).toHaveCount(0);
});

test('copy across a virtual gap includes every selected row in order and respects folded content', async ({ page }) => {
  const entries = history(240);
  entries[119].thought = { summary: 'private-thought' };
  entries[121].text = '[row121] **bold** [label](https://example.com/hidden-url)';
  entries[123].text += '\n\n' + Array.from({ length: 80 }, (_, i) => 'paragraph-' + i).join('\n\n');
  entries[125] = { id: 'r125', parent: 'r124', ts: 125, type: 'tool_result', ok: true,
    tool_name: 'read', summary: '[row125] summary', output: 'folded-output' };
  const { root, row } = await desk(page, entries);
  await root.evaluate(s => { s.scrollTop = 0; });
  await expect(row(2)).toBeInViewport();
  await row(2).locator('p').evaluate(p => getSelection()!.setBaseAndExtent(p.firstChild!, 1, p.firstChild!, 5));
  await root.evaluate(s => { s.scrollTop = s.scrollHeight; });
  await expect(row(238)).toBeInViewport();
  await expect(row(120)).toHaveCount(0);
  const [text, reverse] = await row(238).locator('p').evaluate(p => {
    const selection = getSelection()!;
    selection.extend(p.firstChild!, 8);
    // Use an isolated clipboard so tests never change the system clipboard.
    const copy = () => {
      const data = new DataTransfer();
      const event = new Event('copy', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      return p.dispatchEvent(event) ? selection.toString() : data.getData('text/plain');
    };
    const forward = copy();
    selection.setBaseAndExtent(selection.focusNode!, selection.focusOffset, selection.anchorNode!, selection.anchorOffset);
    return [forward, copy()];
  });
  expect(reverse).toBe(text);
  expect(text.startsWith('row2] hello')).toBe(true);
  expect(text.trimEnd().endsWith('[row238]')).toBe(true);
  expect(text.match(/row\d+/g)).toEqual(Array.from({ length: 237 }, (_, i) => 'row' + (i + 2)));
  expect(text).toContain('bold');
  expect(text.match(/paragraph-\d+/g)).toHaveLength(80);
  expect(text).not.toMatch(/private-thought|hidden-url|folded-output/);
  await expect(row(120)).toHaveCount(0);
});

test('undo above the viewport keeps the current line in place', async ({ page }) => {
  const entries = history(220);
  entries[7].changes = [{ path: 'src/auth.rs', source: 'starvessel', added: 1, removed: 0 }];
  const { root, row } = await desk(page, entries);
  await root.evaluate(s => { s.scrollTop = 116; });
  await expect(row(7)).toBeInViewport();
  const top = () => row(7).evaluate(li => li.getBoundingClientRect().top);
  const before = await top();
  await row(7).getByTestId('starvessel-change-card').getByRole('button').click();
  await expect(page.getByTestId('undo-report-banner')).toBeAttached();
  await expect.poll(async () => Math.abs(await top() - before)).toBeLessThan(1);
});

test('external changes, tool output scroll and archived details survive a round trip', async ({ page }) => {
  const entries = history(240);
  entries[1] = { id: 'r1', parent: 'r0', ts: 1, type: 'tool_result', tool_name: 'exec', ok: true,
    summary: 'output', output: 'long output\n'.repeat(100),
    changes: [{ path: 'a.log', source: 'external_exec', added: 2, removed: 0 }] };
  entries[3].peer_track = { trackId: 't', peerId: 'p', peerName: 'test', status: 'done', elapsedSecs: 5,
    handoffSummary: 'summary', handoffDir: '.', progressText: 'ok', filesTouched: 0, filesPlanned: 0,
    usage: { kind: 'unknown' }, logs: ['archived text'] };
  const { root, row } = await desk(page, entries);
  await root.evaluate(s => { s.scrollTop = 0; });
  const toggle = row(1).getByTestId('external-changes-row').locator('[aria-expanded]');
  const pre = row(1).locator('pre');
  await toggle.click();
  await row(3).locator('summary').click();
  await expect(row(3).getByText('archived text')).toBeVisible();
  await pre.evaluate(p => { p.scrollTop = 420; });
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await root.evaluate(s => { s.scrollTop = s.scrollHeight; });
  await expect(row(1)).toHaveCount(0);
  await expect(row(3)).toHaveCount(0);
  await root.evaluate(s => { s.scrollTop = 0; });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(row(3).getByText('archived text')).toBeVisible();
  await expect.poll(() => pre.evaluate(p => p.scrollTop)).toBe(420);
});

for (const size of [30, 240]) {
  test(`Porthole can reveal a folded read and return to the latest message (${size} entries)`, async ({ page }) => {
    const entries = history(size);
    entries[3] = { id: 'r3', parent: 'r2', ts: 3, type: 'assistant',
      tool_calls: [{ id: 'read1', name: 'read', args: { path: 'README.md' } }] };
    entries[4] = { id: 'r4', parent: 'r3', ts: 4, type: 'tool_result', tool_name: 'read',
      call_id: 'read1', ok: true, summary: 'read ok', output: 'output\n'.repeat(5) };
    const { root, row, gap } = await desk(page, entries);
    await root.evaluate(s => { s.scrollTop = 0; });
    await row(2).locator('.sv-turn-no').click();
    const drawer = page.getByTestId('porthole-panel');
    await drawer.getByRole('button', { name: /^星舟 ?读取/ }).click();
    await root.evaluate(s => { s.scrollTop = s.scrollHeight; });
    await expect.poll(gap).toBeLessThanOrEqual(1);
    await expect(row(4)).not.toBeInViewport();
    await drawer.getByRole('button', { name: '在对话中定位' }).click();
    await expect(row(4).getByTestId('tool-result-row')).toBeInViewport();
    await expect(row(4).locator('.sv-inspect-link')).toBeFocused();
    await page.getByTestId('scroll-to-bottom-btn').click();
    await expect(row(size - 1)).toBeInViewport();
    await expect.poll(gap).toBeLessThanOrEqual(1);
  });
}
