import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LoopKineticStage, deriveKineticLoopModel } from '../components/LoopKineticStage';
import { requestContext, requestIndex, requestsForTurn, toolSteps } from '../components/request-history';
import type { ConfirmRequest, ContextSnapshot, HookApplied, LoopBeat, SessionEntry, ToolCallItem } from '../core/client';
import { emptySession, indexTurns, sessionReducer } from '../core/stream-reducer';
import { getT } from '../i18n';

const context: ContextSnapshot = { totalTokens: 0, limitTokens: 128000, cachedTokens: 0, cacheHitRatio: 0, buckets: [], turnDeltas: [] };
const beat: LoopBeat = { turnIndex: 1, stepIndex: 4, stage: 'next', state: 'done', headline: '' };
const base = { context, beat, selectedTurnIndex: 1, isRunning: false, pendingConfirm: null };
const user: SessionEntry = { id: 'u', parent: null, ts: 1, type: 'user', text: '核对实现' };
const read: ToolCallItem = { id: 'read', name: 'read', args: { path: 'src/main.rs', offset: 2 } };
const exec: ToolCallItem = { id: 'check', name: 'exec', args: { command: 'cargo test' } };
const first: SessionEntry = {
  id: 'a', parent: 'u', type: 'assistant', ts: 2, turn_index: 27, tool_calls: [read, exec],
  context: { buckets: [100, 40, 0, 60], cached_tokens: 50, limit_tokens: 1000, system_preview: 'v1', rules_preview: ['规则 A'] },
  usage: { in: 200, out: 8, cached_read: 50 },
  thought: { summary: '先读取实现', opaque: { wire: 'wire', kind: 'kind', payload: 'DO_NOT_SHOW' } },
};
const result: SessionEntry = {
  id: 'r', parent: 'a', type: 'tool_result', ts: 3, call_id: 'read', tool_name: 'read', ok: true, skipped: false, output: 'fn main() {}',
};
const command: SessionEntry = {
  id: 'x', parent: 'r', type: 'tool_result', ts: 4, call_id: 'check', tool_name: 'exec', ok: true, skipped: false,
  executed_call: { ...exec, args: { command: 'cargo test --lib' } }, duration_ms: 52, output: 'passed', blob: 'blobs/x',
};
const steer: SessionEntry = { id: 's', parent: 'x', type: 'steer', ts: 5, text: '再看错误码' };
const hook: HookApplied = { ruleId: 'check', slot: 'after_tool', kind: 'run', ruleName: '构建检查',
  summary: '检查编译', argv: ['cargo', 'check', '--quiet'], exitCode: 0, durationMs: 260 };
const last: SessionEntry = {
  id: 'b', parent: 's', type: 'assistant', ts: 6, turn_index: 28, text: '完成',
  context: { buckets: [100, 40, 260, 100], cached_tokens: 50, limit_tokens: 1000, rules_preview: ['规则 B'] },
  usage: { in: 500, out: 10, cached_read: 0 },
  hook_applied: [hook, { ruleId: 'hint', slot: 'before_prompt', kind: 'hint', ruleName: '约定', summary: '简短' }],
};
const entries = [user, first, result, command, steer, last];

describe('one request per model decision', () => {
  it('keeps a batch together, groups each rule by its actual slot, and ignores transient exec output', () => {
    const steps = requestsForTurn(entries, indexTurns(entries), 1);
    expect(steps).toHaveLength(2);
    expect(steps.map(s => s.hooks.map(h => h.hook.ruleId))).toEqual([['check'], ['hint']]);
    expect(steps[0].returned).toBe(true);
    expect(requestIndex(steps, 'x')).toBe(0);
    expect(requestIndex(steps, 's')).toBe(1);
    const pending: ConfirmRequest = { id: 'confirm', sessionId: 'ss', toolName: 'read', title: 'read', commandOrPath: 'x',
      callId: 'read2', argsJson: '{}', trustMode: 'ask', reason: 'check' };
    const batch = [user, { ...first, tool_calls: [read, { ...read, id: 'read2' }] },
      { ...first, id: 'tmp', parent: 'a', synthetic: true, text: 'stdout' }];
    const view = deriveKineticLoopModel({ ...base, entries: batch, pendingConfirm: pending });
    expect(view.steps).toHaveLength(1);
    expect(view.actions.map(a => a.kind === 'tool' && a.tool.confirm?.id)).toEqual([undefined, 'confirm']);
    expect(toolSteps(steps[0], null).map(t => t.result?.id)).toEqual(['r', 'x']);
  });

  it('follows the active request while streaming and keeps a manual selection stable', () => {
    const live = { ...base, entries: entries.slice(0, -1), beat: { ...beat, state: 'reasoning' as const, stage: 'reason' as const },
      isRunning: true, context: { ...context, totalTokens: 510, cachedTokens: 111 } };
    const latest = deriveKineticLoopModel(live);
    expect(latest.index).toBe(1);
    expect(latest.cacheKnown).toBe(false);
    const pinned = deriveKineticLoopModel({ ...live, selectedEntryId: 'x' });
    expect(pinned.index).toBe(0);
    expect(pinned.running).toBe(true); // the turn is still live while the request inspector is pinned
    expect(pinned.streaming).toBe(false);
    expect(pinned.snapshot?.totalTokens).toBe(200);
    const selected = sessionReducer({ ...emptySession, entries }, { kind: 'select', selection: 1, inspection: { entryId: 'a' } });
    expect(selected.inspection?.entryId).toBe('a');
    const followed = sessionReducer(selected, { kind: 'delta', sessionId: '', delta: { kind: 'entry_added',
      entry: { ...user, id: 'u2', parent: 'b' } } });
    expect(followed.inspection).toBeUndefined();
  });

  it('shows a rule while paused and replaces the live event once its terminal record commits', () => {
    const history = [user, first, result, command];
    const pending = sessionReducer({ ...emptySession, entries: history }, { kind: 'hook_applied', sessionId: '', hook });
    const before = deriveKineticLoopModel({ ...base, entries: pending.entries, pendingHooks: pending.pendingHooks });
    expect(before.request.hooks).toEqual([{ hook }]);
    const meta: SessionEntry = { id: 'm', type: 'meta', parent: command.id, ts: 5, hook_applied: [hook] };
    const done = sessionReducer(pending, { kind: 'delta', sessionId: '', delta: { kind: 'entry_added', entry: meta } });
    const after = deriveKineticLoopModel({ ...base, entries: done.entries, pendingHooks: done.pendingHooks });
    expect(after.request.hooks).toEqual([{ hook, owner: meta }]);
  });

  it('preserves an exact workspace path, including spaces, without extracting paths from shell arguments', () => {
    const file = 'src/目录 含空格/main.rs';
    const history = [user, { ...first, tool_calls: [{ ...read, args: { path: file } }, exec] }, result, command, steer, last];
    const snapshot = requestContext(history, last, getT());
    expect(snapshot.filePaths).toEqual([file, undefined]);
    expect(snapshot.midSessionNotes).toBe(false);
  });

  it('uses only the selected parent chain, current usage and post-compaction inputs', () => {
    const other: SessionEntry = { ...last, id: 'other', parent: 'u', text: '其他分支' };
    const view = requestContext([...entries.slice(0, -1), other, last], last, getT());
    expect(view.limitTokens).toBe(1000);
    expect(view.cachedTokens).toBe(0);
    expect(view.turnDeltas.map(d => d.tokensDelta)).toEqual([260, 40]);
    expect(view.turnDeltas[1].label).toContain('插话');
    expect(view.buckets[2].preview).toEqual(['read src/main.rs', 'exec cargo test --lib']);
    expect(view.buckets[3].preview.join()).not.toContain('其他分支');
    const before = requestContext(entries, first, getT());
    expect(before.buckets[1].preview).toEqual(['规则 A']);
    expect(before.buckets[2].preview).toEqual([]);
    expect(before.buckets[3].preview.join()).not.toContain('再看错误码');
    const compacted = { ...last, context: { ...last.context!, compacted_up_to_id: 'x' } };
    const history = [...entries.slice(0, -1), compacted];
    const after = requestContext(history, compacted, getT());
    expect(after.buckets[2].preview).toEqual([]);
    expect(after.buckets[3].preview).toEqual([getT().loopStage.summarized, '插话 · 再看错误码']);
    expect(requestsForTurn(history, indexTurns(history), 1)[0].returned).toBe(false);
  });

  it('leaves older requests without snapshots blank instead of reusing the current meter', () => {
    const history = [user, { ...first, context: undefined }, { ...user, id: 'u2', parent: 'a' }, { ...last, parent: 'u2' }];
    render(<LoopKineticStage {...base} entries={history} context={{ ...context, totalTokens: 900 }} />);
    expect(screen.queryByTestId('model-request')).toBeNull();
    fireEvent.click(screen.getByTestId('toggle-requests'));
    expect(screen.getByText('没有这次请求的上下文记录')).toBeVisible();
    expect(screen.queryByTestId('request-context')).toBeNull();
  });

  it('shows actual arguments and recorded command only on demand, without private reasoning or stale expansion', () => {
    const { rerender } = render(<LoopKineticStage {...base} entries={entries} />);
    expect(screen.queryByTestId('execution-detail')).toBeNull();
    const rows = screen.getAllByTestId('inspect-execution');
    const [file, run, rule] = rows;
    expect(rows.map(r => r.textContent)).toEqual([
      '读取文件成功src/main.rs', '运行命令已改参 · 成功cargo test --lib', '运行规则成功构建检查',
      '插话再看错误码', '规则提醒已附带提醒约定',
    ]);
    expect(screen.getByTestId('turn-reply')).toHaveTextContent('完成');
    expect(screen.getByTestId('turn-steps')).not.toHaveTextContent('跳过');
    fireEvent.click(file);
    expect(screen.getByTestId('execution-detail')).toHaveTextContent('"offset": 2');
    expect(screen.getByTestId('execution-detail')).toHaveTextContent('结果已带入下一次模型请求');
    fireEvent.click(file);
    fireEvent.click(run);
    const detail = within(screen.getByTestId('execution-detail'));
    expect(detail.getByText('cargo test')).toBeVisible();
    expect(detail.getByText('cargo test --lib')).toBeVisible();
    expect(detail.getByText(/输出已截断/)).toBeVisible();
    expect(detail.getByText(/结果已带入下一次模型请求/)).toBeVisible();
    fireEvent.click(rule);
    expect(screen.getByText('cargo check --quiet')).toBeVisible();
    expect(screen.getByTestId('porthole-cache-chip')).toHaveTextContent('输入复用 0%');
    expect(screen.getByTestId('context-summary')).toHaveTextContent('+300');
    fireEvent.click(screen.getByTestId('toggle-context'));
    expect(screen.getByTestId('request-deltas')).toHaveTextContent('+300');
    fireEvent.click(screen.getByTestId('toggle-requests'));
    fireEvent.click(screen.getByTestId('porthole-prev-request'));
    expect(screen.getByText('先读取实现')).toBeVisible();
    expect(document.body.textContent).not.toContain('DO_NOT_SHOW');
    expect(screen.getByTestId('turn-reply')).toHaveTextContent('完成');
    expect(screen.getByTestId('porthole-cache-chip')).toHaveTextContent('输入复用 25%');
    rerender(<LoopKineticStage {...base} entries={[{ ...user, id: 'new' }]} />);
    expect(screen.queryByTestId('execution-detail')).toBeNull();
  });

  it('distinguishes an unknown cache from zero, and original proposals from unverifiable legacy arguments', () => {
    const legacy = { ...first, tool_calls: [read], context: { buckets: first.context!.buckets, cached_tokens: 199 }, usage: undefined };
    render(<LoopKineticStage {...base} entries={[user, legacy, { ...result, skipped: undefined }]} />);
    expect(screen.getByTestId('porthole-cache-chip')).toHaveTextContent('未报告缓存');
    expect(screen.queryByTestId('cache-tape-strip')).toBeNull();
    expect(screen.queryByTestId('tape-cached-seg')).toBeNull();
    expect(screen.getByTestId('inspect-execution')).not.toHaveTextContent('src/main.rs');
    fireEvent.click(screen.getByTestId('inspect-execution'));
    expect(screen.getByTestId('execution-detail')).toHaveTextContent('只能查看模型提议');
  });

  it('opens the exact call of a batch, even when results arrived in reverse order', () => {
    const second = { ...read, id: 'read2', args: { path: 'src/lib.rs' } };
    const history = [user, { ...first, tool_calls: [read, second] },
      { ...result, id: 'r2', call_id: second.id, output: 'pub mod library;' }, { ...result, parent: 'r2' }];
    render(<LoopKineticStage {...base} entries={history} inspection={{ entryId: first.id, callId: second.id }} />);
    const [a, b] = screen.getAllByTestId('inspect-execution');
    expect(a).toHaveAttribute('aria-expanded', 'false');
    expect(b).toHaveAttribute('aria-expanded', 'true');
    const detail = screen.getByTestId('execution-detail');
    expect(detail).toHaveTextContent('src/lib.rs');
    expect(detail).toHaveTextContent('pub mod library;');
    expect(detail).not.toHaveTextContent('fn main()');
  });

  it('folds consecutive successful lookups, never failures or pending commands, and reveals a targeted result', () => {
    const calls = Array.from({ length: 5 }, (_, i) => ({ ...read, id: 'f' + i, args: { path: i + '.rs' } }));
    const history = [user, { ...first, tool_calls: [...calls, exec] }, ...calls.map((call, i) => ({
      ...result, id: 'r' + i, parent: i ? 'r' + (i - 1) : first.id, call_id: call.id, ok: i < 4, output: 'file-' + i,
    }))];
    const pending: ConfirmRequest = { id: 'c', callId: exec.id, sessionId: 's', title: 'exec', toolName: 'exec',
      commandOrPath: 'cargo test', argsJson: JSON.stringify(exec.args), trustMode: 'ask', reason: '规则要求确认' };
    const props = { ...base, entries: history, pendingConfirm: pending };
    const { rerender } = render(<LoopKineticStage {...props} />);
    const trace = screen.getByTestId('request-trace');
    expect(trace).toHaveTextContent('查阅与搜索4 次');
    expect(trace).toHaveTextContent(getT().turnStream.failed + '4.rs');
    expect(trace).toHaveTextContent('待确认cargo test规则要求确认');
    expect(trace).not.toHaveTextContent('每次问我');
    expect(trace).not.toHaveTextContent('file-1');
    rerender(<LoopKineticStage {...props} inspection={{ entryId: 'r1' }} />);
    expect(trace).toHaveTextContent('file-1');
    expect(trace).not.toHaveTextContent('file-0');
    expect(trace).not.toHaveTextContent('file-2');
    expect(trace).toHaveTextContent('待确认');
  });

  it('points a short reply preview back to the original message', () => {
    const onJump = vi.fn();
    const reply = { ...last, parent: user.id, text: '## **验证通过**\n\n很长的下文', hook_applied: [] };
    render(<LoopKineticStage {...base} entries={[user, reply]} onJumpToEntry={onJump} />);
    const row = screen.getByTestId('turn-reply');
    expect(row).toHaveTextContent('验证通过');
    expect(row).not.toHaveTextContent('**');
    expect(row).not.toHaveTextContent('很长的下文');
    fireEvent.click(row);
    expect(onJump).toHaveBeenCalledWith(reply);
    expect(screen.queryByTestId('execution-detail')).toBeNull();
  });

  it('preserves failures and the stop reason instead of inventing a successful answer', () => {
    const stopped = { ...beat, rationale: '已取消' };
    render(<LoopKineticStage {...base} beat={stopped} entries={[user, first, result, { ...command, ok: false }]} />);
    expect(screen.getByTestId('turn-steps')).toHaveTextContent(getT().turnStream.failed);
    expect(screen.getByTestId('turn-stopped')).toHaveTextContent('已取消');
    expect(screen.queryByTestId('turn-reply')).toBeNull();
    expect(screen.queryByText(getT().loopStage.progress.done)).toBeNull();
  });

  it.each([
    [{ skipped: true }, '跳过'],
    [{ synthetic: true, interrupted: true, uncertain: true }, '结果不确定'],
  ])('does not claim an unexecuted or uncertain call ran', (flags, status) => {
    render(<LoopKineticStage {...base} entries={[user, { ...first, tool_calls: [read] }, { ...result, ...flags, ok: false }]} />);
    const row = screen.getByTestId('inspect-execution');
    expect(row).toHaveTextContent(status);
    expect(row).not.toHaveTextContent('星舟执行');
    fireEvent.click(row);
    expect(screen.getByTestId('execution-detail')).toHaveTextContent('模型原提议');
  });
});
