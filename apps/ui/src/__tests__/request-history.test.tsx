import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { rulerScale } from '../components/context-ruler';
import { LoopKineticStage, turnModel } from '../components/LoopKineticStage';
import { findInspected, requestContents, roundEvents, roundsForTurn } from '../components/request-history';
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
  id: 'r', parent: 'a', type: 'tool_result', ts: 3, call_id: 'read', tool_name: 'read', ok: true, skipped: false,
  summary: '读取 src/main.rs', output: 'fn main() {}',
};
const command: SessionEntry = {
  id: 'x', parent: 'r', type: 'tool_result', ts: 4, call_id: 'check', tool_name: 'exec', ok: true, skipped: false,
  executed_call: { ...exec, args: { command: 'cargo test --lib' } }, duration_ms: 52, summary: '命令退出码 0', output: 'passed', blob: 'blobs/x',
};
const steer: SessionEntry = { id: 's', parent: 'x', type: 'steer', ts: 5, text: '再看错误码' };
const hook: HookApplied = { ruleId: 'check', slot: 'after_tool', kind: 'run', ruleName: '构建检查',
  summary: '检查编译', argv: ['cargo', 'check', '--quiet'], exitCode: 0, durationMs: 260 };
const hint: HookApplied = { ruleId: 'hint', slot: 'before_prompt', kind: 'hint', ruleName: '约定', summary: '简短' };
const last: SessionEntry = {
  id: 'b', parent: 's', type: 'assistant', ts: 6, turn_index: 28, text: '完成',
  context: { buckets: [100, 40, 260, 100], cached_tokens: 50, limit_tokens: 1000, rules_preview: ['规则 B'] },
  usage: { in: 500, out: 10, cached_read: 0 },
  hook_applied: [hook, hint],
};
const entries = [user, first, result, command, steer, last];
const pending: ConfirmRequest = { id: 'confirm', sessionId: 'ss', toolName: 'exec', title: 'exec', commandOrPath: 'cargo test',
  callId: 'check', argsJson: JSON.stringify(exec.args), trustMode: 'ask', reason: '规则要求确认' };

const roundsOf = (history: SessionEntry[], turn = 1) => roundsForTurn(history, indexTurns(history), turn);
const rowsOf = (node: HTMLElement) => within(node).getAllByTestId('trace-row').map(row => row.textContent);
const blocks = () => screen.getAllByTestId('model-request');
const row = (text: string | RegExp) => screen.getAllByTestId('inspect-execution').find(r =>
  typeof text === 'string' ? r.textContent!.includes(text) : text.test(r.textContent!))!;

describe('one block per model request', () => {
  it('keeps a batch together, groups each rule by its actual slot, and ignores transient exec output', () => {
    const rounds = roundsOf(entries);
    expect(rounds).toHaveLength(2);
    expect(rounds.map(r => r.hooks.map(h => h.hook.ruleId))).toEqual([['check'], ['hint']]);
    expect(rounds[0].sent.map(e => e.id)).toEqual(['r', 'x', 's']);
    expect(rounds[1]).toMatchObject({ previous: first, sent: [], compacted: false });
    expect(roundEvents(rounds[0]).map(e => e.kind)).toEqual(['model', 'tool', 'edited', 'tool', 'rule', 'note']);
    expect(roundEvents(rounds[1], rounds[0]).map(e => e.kind)).toEqual(['reminder', 'model']);
    // The daemon reports prompt rules on every request. Only the first one gets a row.
    expect(roundEvents({ ...rounds[1] }, rounds[1]).map(e => e.kind)).toEqual(['model']);

    const batch = [user, first, { ...first, id: 'tmp', parent: 'a', synthetic: true, text: 'stdout' }];
    const view = turnModel({ ...base, entries: batch, pendingConfirm: pending });
    expect(view.rounds).toHaveLength(1);
    expect(view.events[0].map(e => e.kind === 'tool' && (e.tool.confirm?.id ?? e.tool.state))).toEqual([false, 'todo', 'confirm']);
  });

  it('opens the next request while the model answers, without inventing cache reads', () => {
    const live = { ...base, entries: entries.slice(0, -1), beat: { ...beat, state: 'reasoning' as const },
      isRunning: true, context: { ...context, totalTokens: 510, cachedTokens: 111 } };
    const view = turnModel(live);
    expect(view.rounds).toHaveLength(2);
    expect(view.rounds[1].assistant).toBeUndefined();
    expect(view.rounds[1].meter).toMatchObject({ totalTokens: 510, cacheKnown: false });
    expect(view.rounds[0].sent.map(e => e.id)).toEqual(['r', 'x', 's']);
    // The reply commits just before the beat moves on. That must not open a third request.
    expect(turnModel({ ...live, entries, context: { ...context, totalTokens: 500 } }).rounds).toHaveLength(2);

    render(<LoopKineticStage {...live} />);
    expect(blocks()[1]).toHaveTextContent('请求 2510估算');
    expect(blocks()[1]).toHaveTextContent('正在等待模型答复');
    expect(screen.getByTestId('context-legend')).toHaveTextContent('复用量由服务商随答复返回');
    expect(screen.queryByTestId('tape-cached-seg')).toBeNull();
    fireEvent.click(within(blocks()[0]).getByRole('button', { name: /请求 1/ }));
    expect(screen.getByTestId('request-context')).toHaveTextContent('请求 1 的上下文');
    expect(screen.getByTestId('request-context')).toHaveTextContent('200 / 1k');
  });

  it('runs leading lookups together and everything else one at a time', () => {
    const lib = { ...read, id: 'lib', args: { path: 'src/lib.rs' } };
    const calls = [read, lib, exec, { ...exec, id: 'fmt' }];
    const view = (history: SessionEntry[], state: LoopBeat['state'] = 'acting') => turnModel({
      ...base, isRunning: true, beat: { ...beat, state }, entries: [user, { ...first, tool_calls: calls }, ...history],
    }).events[0].map(e => e.kind === 'tool' ? e.tool.state ?? 'done' : e.kind);
    expect(view([])).toEqual(['model', 'run', 'run', 'todo', 'todo']);
    expect(view([result, { ...result, id: 'r2', call_id: 'lib' }])).toEqual(['model', 'done', 'done', 'run', 'todo']);
    expect(view([result, { ...result, id: 'r2', call_id: 'lib' }, command, { ...command, id: 'x2', call_id: 'fmt' }]).at(-1)).toBe('checking');
  });

  it('replaces a live rule event once its terminal record commits', () => {
    const history = [user, first, result, command];
    const paused = sessionReducer({ ...emptySession, entries: history }, { kind: 'hook_applied', sessionId: '', hook });
    expect(turnModel({ ...base, entries: paused.entries, pendingHooks: paused.pendingHooks }).rounds[0].hooks).toEqual([{ hook }]);
    const meta: SessionEntry = { id: 'm', type: 'meta', parent: command.id, ts: 5, hook_applied: [hook] };
    const done = sessionReducer(paused, { kind: 'delta', sessionId: '', delta: { kind: 'entry_added', entry: meta } });
    expect(turnModel({ ...base, entries: done.entries, pendingHooks: done.pendingHooks }).rounds[0].hooks).toEqual([{ hook, owner: meta }]);
  });

  it('forgets a picked step when the conversation moves on', () => {
    const selected = sessionReducer({ ...emptySession, entries }, { kind: 'select', selection: 1, inspection: { entryId: 'a' } });
    expect(selected.inspection?.entryId).toBe('a');
    const followed = sessionReducer(selected, { kind: 'delta', sessionId: '', delta: { kind: 'entry_added',
      entry: { ...user, id: 'u2', parent: 'b' } } });
    expect(followed.inspection).toBeUndefined();
  });
});

describe('what a request held', () => {
  it('uses only the selected parent chain and post-compaction inputs, compared with the request before', () => {
    const other: SessionEntry = { ...last, id: 'other', parent: 'u', text: '其他分支' };
    const view = requestContents([...entries.slice(0, -1), other, last], last, getT(), first);
    expect(view.buckets.map(b => b.delta)).toEqual([0, 0, 260, 40]);
    expect(view.buckets[2].lines.map(l => l.text)).toEqual(['read src/main.rs', 'exec cargo test --lib']);
    expect(view.buckets[3].lines.map(l => l.text)).toEqual(['你 · 核对实现', '插话 · 再看错误码']);
    const before = requestContents(entries, first, getT());
    expect(before.buckets.map(b => [b.delta, b.lines.map(l => l.text)])).toEqual([[0, ['v1']], [0, ['规则 A']], [0, []], [0, ['你 · 核对实现']]]);

    const compacted = { ...last, context: { ...last.context!, compacted_up_to_id: 'x' } };
    const history = [...entries.slice(0, -1), compacted];
    const after = requestContents(history, compacted, getT(), first);
    expect(after.buckets[2].lines).toEqual([]);
    expect(after.buckets[3].lines.map(l => l.text)).toEqual([getT().loopStage.summarized, '插话 · 再看错误码']);
    // Summarized results never reached the next request. The steer after the cut did.
    expect(roundsOf(history)[0].sent.map(e => e.id)).toEqual(['s']);
    expect(roundsOf(history)[1].compacted).toBe(true);
  });

  it('preserves an exact workspace path, including spaces, without extracting paths from shell arguments', () => {
    const file = 'src/目录 含空格/main.rs';
    const history = [user, { ...first, tool_calls: [{ ...read, args: { path: file } }, exec] }, result, command, steer, last];
    const { buckets, midSessionNotes } = requestContents(history, last, getT());
    expect(buckets[2].lines.map(l => l.path)).toEqual([file, undefined]);
    expect(midSessionNotes).toBe(false);
  });

  it('compares the first request of a turn with the last one before it', () => {
    const next = [...entries, { ...user, id: 'u2', parent: 'b' }, { ...last, id: 'c', parent: 'u2' }];
    expect(roundsOf(next, 2)[0].previous).toBe(last);
  });

  it('draws the whole window once compaction is near, and round steps otherwise', () => {
    expect(rulerScale(24600, 128000)).toMatchObject({ max: 30000, major: 10000, whole: false });
    expect(rulerScale(110000, 128000)).toMatchObject({ max: 128000, major: 32000, whole: true });
  });
});

describe('reading a turn', () => {
  it('lists who did what in order, with details, arguments and private data kept out until asked for', () => {
    const { rerender } = render(<LoopKineticStage {...base} entries={entries} />);
    expect(screen.queryByTestId('execution-detail')).toBeNull();
    expect(blocks().map(rowsOf)).toEqual([[
      '模型要求调用 2 个工具', '星舟读取 src/main.rs', '你改了参数原提议 cargo test', '星舟运行 cargo test --lib52ms',
      '规则检查 cargo check --quiet260ms', '你插话：再看错误码',
    ], ['规则附带提醒：约定', '模型完成']]);
    expect(blocks()[1]).toHaveTextContent('复用 0');
    expect(blocks()[1]).toHaveTextContent('+300');

    fireEvent.click(row('读取 src/main.rs'));
    const detail = screen.getByTestId('execution-detail');
    expect(detail).toHaveTextContent('"offset": 2');
    expect(detail).toHaveTextContent('fn main() {}');
    expect(detail).toHaveTextContent('已带入请求 2');
    // The daemon's summary of a read only repeats the row.
    expect(detail).not.toHaveTextContent('读取 src/main.rs');
    fireEvent.click(row('读取 src/main.rs'));
    fireEvent.click(row('cargo test --lib'));
    expect(screen.getByTestId('execution-detail')).toHaveTextContent('命令退出码 0passed输出已截断');
    fireEvent.click(row('cargo check'));
    expect(screen.getAllByTestId('execution-detail')[1]).toHaveTextContent('规则构建检查时机调工具后退出码 0');
    expect(screen.getAllByTestId('execution-detail')[1]).not.toHaveTextContent('已带入');
    fireEvent.click(row('要求调用 2 个工具'));
    expect(screen.getAllByTestId('execution-detail')[0]).toHaveTextContent('输出8 tokens思考先读取实现');
    expect(document.body.textContent).not.toContain('DO_NOT_SHOW');

    rerender(<LoopKineticStage {...base} entries={[{ ...user, id: 'new' }]} />);
    expect(screen.queryByTestId('execution-detail')).toBeNull();
  });

  it('draws a line only for what the next request carried', () => {
    const { unmount } = render(<LoopKineticStage {...base} entries={entries} />);
    const lines = () => within(blocks()[0]).getAllByTestId('trace-row').map(r => r.dataset.line);
    // A passing check happens on the way, but its result is not sent to the model.
    expect(lines()).toEqual([undefined, 'start', 'pass', 'both', 'pass', 'both']);
    expect(within(blocks()[1]).getByTestId('return-line')).toBeInTheDocument();
    unmount();
    render(<LoopKineticStage {...base} entries={[user, first, result, command]} />);
    expect(lines().every(line => line === undefined)).toBe(true);
    expect(screen.queryByTestId('return-line')).toBeNull();
  });

  it('shows the context of the picked request, and the newest one by default', () => {
    render(<LoopKineticStage {...base} entries={entries} />);
    const pinned = screen.getByTestId('request-context');
    expect(pinned).toHaveTextContent('请求 2 的上下文500 / 1k');
    expect(screen.getByTestId('context-legend')).toHaveTextContent('复用 0新算约 500窗口已用 50%');
    const head = within(blocks()[0]).getByRole('button', { name: /请求 1/ });
    expect(head).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(head);
    expect(head).toHaveAttribute('aria-pressed', 'true');
    expect(pinned).toHaveTextContent('请求 1 的上下文200 / 1k');
    expect(screen.getByTestId('context-legend')).toHaveTextContent('复用 50新算约 150窗口已用 20%');
    // An open bucket stays open, so two requests can be compared.
    fireEvent.click(screen.getByTestId('ctx-bucket-rules_and_notes'));
    expect(screen.getByTestId('ctx-bucket-detail-rules_and_notes')).toHaveTextContent('规则 A');
    fireEvent.click(within(blocks()[1]).getByRole('button', { name: /请求 2/ }));
    expect(screen.getByTestId('ctx-bucket-detail-rules_and_notes')).toHaveTextContent('规则 B');
  });

  it('leaves requests without a snapshot blank instead of reusing the current meter', () => {
    const history = [user, { ...first, context: undefined }, { ...user, id: 'u2', parent: 'a' }, { ...last, parent: 'u2' }];
    render(<LoopKineticStage {...base} entries={history} context={{ ...context, totalTokens: 900 }} />);
    expect(blocks()[0]).toHaveTextContent('没有这次请求的上下文记录');
    expect(screen.getByTestId('request-context')).toHaveTextContent('没有这次请求的上下文记录');
    expect(screen.queryByTestId('token-ruler')).toBeNull();
    expect(screen.queryByTestId('swiss-context-ledger')).toBeNull();
  });

  it('distinguishes an unknown cache from zero, and original proposals from unverifiable legacy arguments', () => {
    const legacy = { ...first, tool_calls: [read], context: { buckets: first.context!.buckets, cached_tokens: 199 }, usage: undefined };
    render(<LoopKineticStage {...base} entries={[user, legacy, { ...result, skipped: undefined }]} />);
    expect(blocks()[0]).toHaveTextContent('未报告缓存');
    expect(screen.getByTestId('context-legend')).toHaveTextContent('服务商未报告缓存');
    expect(screen.queryByTestId('cache-tape-strip')).toBeNull();
    fireEvent.click(row('src/main.rs'));
    expect(screen.getByTestId('execution-detail')).toHaveTextContent('只能查看模型提议');
  });

  it('opens the exact call of a batch, even when results arrived in reverse order', () => {
    const second = { ...read, id: 'read2', args: { path: 'src/lib.rs' } };
    const history = [user, { ...first, tool_calls: [read, second] },
      { ...result, id: 'r2', call_id: second.id, output: 'pub mod library;' }, { ...result, parent: 'r2' }];
    render(<LoopKineticStage {...base} entries={history} inspection={{ entryId: first.id, callId: second.id }} />);
    expect(row('src/main.rs')).toHaveAttribute('aria-expanded', 'false');
    expect(row('src/lib.rs')).toHaveAttribute('aria-expanded', 'true');
    expect(row('src/lib.rs')).toHaveFocus();
    expect(screen.getByTestId('execution-detail')).toHaveTextContent('pub mod library;');
    expect(screen.getByTestId('execution-detail')).not.toHaveTextContent('fn main()');
  });

  it('groups consecutive successful lookups, never failures or pending commands, and reveals a targeted result', () => {
    const calls = Array.from({ length: 5 }, (_, i) => ({ ...read, id: 'f' + i, args: { path: i + '.rs' } }));
    const history = [user, { ...first, tool_calls: [...calls, exec] }, ...calls.map((call, i) => ({
      ...result, id: 'r' + i, parent: i ? 'r' + (i - 1) : first.id, call_id: call.id, ok: i < 4, summary: i < 4 ? '读取' : '文件不存在', output: 'file-' + i,
    }))];
    const props = { ...base, entries: history, pendingConfirm: pending };
    const { rerender } = render(<LoopKineticStage {...props} />);
    const steps = screen.getByTestId('turn-steps');
    expect(rowsOf(steps)).toEqual(['模型要求调用 6 个工具', '星舟查阅与搜索 4 次', '星舟读取 4.rs文件不存在', '你是否运行 cargo test规则要求确认']);
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveTextContent('待确认');
    expect(steps).not.toHaveTextContent('file-1');
    rerender(<LoopKineticStage {...props} inspection={{ entryId: 'r1' }} />);
    expect(steps).toHaveTextContent('file-1');
    expect(steps).not.toHaveTextContent('file-0');
    expect(steps).not.toHaveTextContent('file-2');
  });

  it('tells a rule apart from the reply and file changes recorded on the same entry', () => {
    const saved = { ...last, parent: user.id, hook_applied: [{ ...hook, slot: 'before_stop' as const }],
      changes: [{ path: 'src/a.rs', added: 1, removed: 0, source: 'starvessel' as const }] };
    render(<LoopKineticStage {...base} entries={[user, saved]} inspection={{ entryId: saved.id, ruleId: hook.ruleId }} />);
    expect(row('src/a.rs')).toHaveAttribute('aria-expanded', 'false');
    expect(row('cargo check')).toHaveAttribute('aria-expanded', 'true');
  });

  it('previews a reply in plain text and points back to the message', () => {
    const onJump = vi.fn();
    const reply = { ...last, parent: user.id, text: '## **验证通过**\n\n很长的下文', hook_applied: [] };
    render(<LoopKineticStage {...base} entries={[user, reply]} onJumpToEntry={onJump} />);
    expect(rowsOf(blocks()[0])).toEqual(['模型验证通过']);
    fireEvent.click(row('验证通过'));
    fireEvent.click(screen.getByRole('button', { name: '在对话中定位' }));
    expect(onJump).toHaveBeenCalledWith(reply, undefined);
  });

  it('preserves failures and the stop reason instead of inventing a successful answer', () => {
    const stopped = { ...beat, rationale: '已取消' };
    render(<LoopKineticStage {...base} beat={stopped} entries={[user, first, result, { ...command, ok: false, summary: '命令退出码 101' }]} />);
    expect(row('cargo test --lib')).toHaveTextContent('命令退出码 101');
    expect(screen.getByTestId('turn-stopped')).toHaveTextContent('已停止已取消');
    expect(screen.getByTestId('loop-kinetic-stage')).not.toHaveTextContent('已结束');
  });

  it.each([
    ['你', '跳过 src/main.rs先不要读', { skipped: true, output: '已跳过：先不要读' }],
    ['规则', '跳过 src/main.rs保护源码', { skipped: true, output: '已跳过：规则 guard 已跳过' }],
    ['星舟', '读取 src/main.rs结果不确定应用意外退出', { synthetic: true, interrupted: true, uncertain: true, summary: '应用意外退出' }],
  ])('credits %s for a call that did not run, or whose result is unknown', (who, text, flags) => {
    const rules = [{ id: 'guard', name: '保护源码', slot: 'before_tool' as const, scope: 'global' as const, enabled: true,
      actionKind: 'skip' as const, description: '' }];
    render(<LoopKineticStage {...base} rules={rules} entries={[user, { ...first, tool_calls: [read] }, { ...result, ok: false, ...flags }]} />);
    expect(rowsOf(blocks()[0])[1]).toBe(who + text);
    // An uncertain result gets no "done" mark.
    expect(within(row('src/main.rs')).queryByRole('img') === null).toBe('uncertain' in flags);
  });

  it('says when a turn moved to another model', () => {
    const history = [{ ...user, provider: 'deepseek', model: 'flash' }, { ...first, tool_calls: [] },
      { ...user, id: 'u2', parent: 'a', provider: 'openai', model: 'astra' }, { ...last, parent: 'u2', hook_applied: [] }];
    const { rerender } = render(<LoopKineticStage {...base} selectedTurnIndex={2} entries={history} />);
    expect(rowsOf(screen.getByTestId('turn-steps'))[0]).toBe('你换用模型 openai / astra');
    rerender(<LoopKineticStage {...base} selectedTurnIndex={1} entries={history} />);
    expect(screen.getByTestId('turn-steps')).not.toHaveTextContent('换用模型');
  });
});

describe('long turns', () => {
  const requests = 9;
  const history: SessionEntry[] = [user];
  for (let i = 0; i < requests; i++) {
    const call = { ...exec, id: 'c' + i, args: { command: 'step ' + i } };
    history.push({ ...first, id: 'a' + i, parent: history.at(-1)!.id, thought: undefined, tool_calls: i < requests - 1 ? [call] : [], text: i < requests - 1 ? '' : '完成',
      context: { ...first.context!, buckets: [100, 40, i < 6 ? 100 * i : 10, 60], ...(i >= 6 && { compacted_up_to_id: 'r4' }) } });
    if (i < requests - 1) history.push({ ...command, id: 'r' + i, parent: 'a' + i, call_id: call.id, executed_call: undefined, ok: i !== 2, blob: undefined });
  }

  it('folds settled requests, keeps failures in view and marks where earlier messages were summarized', () => {
    render(<LoopKineticStage {...base} entries={history} />);
    expect(screen.getAllByTestId('folded-request').map(r => r.textContent)).toEqual([0, 1, 3, 4, 5, 6, 7].map(i =>
      expect.stringMatching(new RegExp(`^请求 ${i + 1}${i + 1}运行 step ${i}`))));
    expect(blocks()).toHaveLength(2);
    expect(blocks()[0]).toHaveTextContent('step 2');
    expect(screen.getByTestId('compaction')).toHaveTextContent('星舟把此前的对话精简为摘要700 → 210');
    fireEvent.click(screen.getAllByTestId('folded-request')[3]);
    expect(blocks()).toHaveLength(3);
    expect(screen.getByTestId('request-context')).toHaveTextContent('请求 5 的上下文');
  });

  it('opens the request behind a step picked in the chat', () => {
    render(<LoopKineticStage {...base} entries={history} inspection={{ entryId: 'r4' }} />);
    expect(row('step 4')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('request-context')).toHaveTextContent('请求 5 的上下文');
    const rounds = roundsOf(history);
    expect(findInspected(rounds, rounds.map(r => roundEvents(r)), { entryId: 'a7' })).toMatchObject({ index: 7, event: { kind: 'model' } });
  });
});
