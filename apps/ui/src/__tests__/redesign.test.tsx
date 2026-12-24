import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { diffContentLines, extractContextFilePath, splitContextWindow } from '../components/context-ruler';
import { handleTabListKeyDown } from '../components/tablist-keys';
import { branchGraph } from '../components/BranchGraph';
import { PortholeDrawer } from '../components/PortholeDrawer';
import { TurnStream } from '../components/TurnStream';
import { createFixtureClient } from '../core/fixture-client';
import { formatSessionTime, indexTurns, isNearBottom, shouldUnpinAutoFollow } from '../core/stream-reducer';
import type { ContextSnapshot, LoopBeat, Rule, SessionEntry, SessionSummary } from '../core/client';

const BASE_SESSION: SessionSummary = {
  id: 'sess_test',
  title: '重构鉴权刷新',
  workspace: '/Users/me/api-srv',
  model: 'deepseek-flash',
  trustMode: 'ask',
  updatedAt: 1766041320,
  jsonlPath: '~/.starvessel/sessions/test.jsonl',
};

const BASE_BEAT: LoopBeat = {
  turnIndex: 2,
  stepIndex: 4,
  stage: 'next',
  state: 'done',
  headline: '已完成',
};

const WORKSPACE_CONTEXT: ContextSnapshot = {
  totalTokens: 24600,
  limitTokens: 128000,
  cachedTokens: 19188,
  cacheHitRatio: 0.78,
  buckets: [
    { key: 'system', label: '系统设定', tokens: 800, preview: ['StarVessel 系统设定'] },
    {
      key: 'rules_and_notes',
      label: '规则与记住',
      tokens: 700,
      detailCount: 3,
      preview: ['让 AI 记住：不引入新 crate', 'cargo check'],
    },
    { key: 'files_and_tools', label: '文件与工具', tokens: 5400, preview: ['read src/auth.rs (214L)'] },
    { key: 'conversation', label: '对话', tokens: 17700, preview: ['2 轮对话'] },
  ],
  turnDeltas: [{ label: '读了 src/auth.rs', tokensDelta: 1900 }],
};

describe('Scroll pin & session timestamp helpers', () => {
  it('computes isNearBottom within threshold and handles non-overflowing containers', () => {
    expect(isNearBottom(0, 500, 400)).toBe(true);
    expect(isNearBottom(452, 500, 1000, 48)).toBe(true);
    expect(isNearBottom(451, 500, 1000, 48)).toBe(false);
    expect(isNearBottom(0, 500, 1200, 48)).toBe(false);
  });

  it('prevents false unpin when streaming expands scrollHeight >48px before queued scroll fires', () => {
    expect(
      shouldUnpinAutoFollow({
        scrollTop: 620,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('keep');

    expect(
      shouldUnpinAutoFollow({
        scrollTop: 660,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('keep');

    expect(
      shouldUnpinAutoFollow({
        scrollTop: 580,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('unpin');

    expect(
      shouldUnpinAutoFollow({
        scrollTop: 760,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('pin');
  });

  it('formats recent and same-day timestamps concisely', () => {
    const nowMs = new Date(2026, 11, 19, 14, 30, 0).getTime();
    expect(formatSessionTime(Math.floor(nowMs / 1000) - 20, nowMs)).toBe('刚刚');
    expect(formatSessionTime(Math.floor(nowMs / 1000) - 600, nowMs)).toBe('10 分钟前');
    const earlierToday = Math.floor(new Date(2026, 11, 19, 10, 42, 0).getTime() / 1000);
    expect(formatSessionTime(earlierToday, nowMs)).toBe('10:42');
  });
});

describe('Porthole drawer', () => {
  const drawer = {
    session: BASE_SESSION,
    beat: BASE_BEAT,
    context: WORKSPACE_CONTEXT,
    selectedTurnIndex: 1,
    onChangeTab: vi.fn(),
    onClose: vi.fn(),
    onRevealJsonl: vi.fn(),
    onForkCurrent: vi.fn(),
    onJumpToEntry: vi.fn(),
    onSaveRule: vi.fn(),
  };
  const linearEntries: SessionEntry[] = [
    { id: 'u1', parent: null, ts: 1, type: 'user', turn_index: 1, text: '重构 auth.rs' },
    {
      id: 'a1',
      parent: 'u1',
      ts: 2,
      type: 'assistant',
      turn_index: 1,
      text: '已完成重构',
      changes: [{ path: 'src/auth.rs', added: 42, removed: 18, source: 'starvessel' }],
      hook_applied: [
        { ruleId: 'r2', ruleName: '收尾检查', slot: 'before_stop', kind: 'run', summary: 'cargo check --quiet', exitCode: 0 },
      ],
      context: { buckets: [800, 700, 5400, 17700], cached_tokens: 0, limit_tokens: 128000 },
      usage: { in: 24600, out: 10, cached_read: 19188 },
    },
    { id: 'n2', parent: 'a1', ts: 3, type: 'notes', items: ['保留类型签名'] },
  ];
  const rules: Rule[] = [
    { id: 'r1', name: '改配置前先问我', slot: 'before_tool', scope: 'global', enabled: true, actionKind: 'ask', description: '停下来问我' },
    { id: 'r2', name: '收尾检查', slot: 'before_stop', scope: 'project', enabled: true, actionKind: 'run', description: '',
      argv: ['cargo', 'check', '--quiet'] },
  ];

  it('shows an older file change without inventing a tool, and reveals files from the live request', () => {
    const onRevealPath = vi.fn();
    const { rerender } = render(
      <PortholeDrawer {...drawer} entries={linearEntries} rules={rules} activeTab="inspect" onRevealPath={onRevealPath} />,
    );
    expect(screen.getByTestId('porthole-turn-label')).toHaveTextContent('01');
    expect(screen.getByTestId('turn-steps')).toHaveTextContent('星舟修改 src/auth.rs +42 −18');
    expect(screen.getByTestId('turn-steps')).toHaveTextContent('规则交付前检查 cargo check --quiet');
    expect(screen.getByTestId('turn-steps')).not.toHaveTextContent('写入');

    // The gauge carries zero text inside
    expect(screen.getByTestId('cache-tape-strip').textContent).toBe('');
    expect(screen.getByTestId('context-legend')).toHaveTextContent('复用 19.2k新算约 5.4k窗口已用 19%');
    expect(screen.getByTestId('tape-cached-seg')).toBeInTheDocument();
    expect(screen.getByTestId('tape-new-seg')).toBeInTheDocument();

    const next: SessionEntry = { id: 'u2', parent: 'n2', ts: 4, type: 'user', text: '再读一遍' };
    rerender(
      <PortholeDrawer {...drawer} entries={[...linearEntries, next]} rules={rules} activeTab="inspect" selectedTurnIndex={2}
        isRunning beat={{ ...BASE_BEAT, state: 'reasoning' }} onRevealPath={onRevealPath} />,
    );
    // Mid-session note explanation appears quietly inside the expanded Rules & notes bucket
    fireEvent.click(screen.getByTestId('ctx-bucket-rules_and_notes'));
    expect(screen.getByTestId('ctx-bucket-detail-rules_and_notes')).toHaveTextContent('追加在末尾，保留已有前缀');
    // Files & tools bucket drill-down supports one-click file reveal
    fireEvent.click(screen.getByTestId('ctx-bucket-files_and_tools'));
    fireEvent.click(screen.getByRole('button', { name: '在文件管理器定位 src/auth.rs' }));
    expect(onRevealPath).toHaveBeenCalledWith('src/auth.rs');
  });

  it('draws rules at their moments in plain language and links to the last run', () => {
    const onSaveRule = vi.fn();
    const onSelectTurn = vi.fn();
    const onChangeTab = vi.fn();
    render(
      <PortholeDrawer {...drawer} entries={linearEntries} rules={rules} activeTab="rules"
        onSaveRule={onSaveRule} onSelectTurn={onSelectTurn} onChangeTab={onChangeTab} />,
    );
    // Branches stays hidden while nothing has been forked
    expect(screen.getByTestId('porthole-tab-inspect')).toBeInTheDocument();
    expect(screen.queryByTestId('porthole-tab-branches')).toBeNull();
    const panel = screen.getByTestId('porthole-panel');
    expect(within(panel).getAllByRole('heading').map((h) => h.textContent)).toEqual([
      '发给模型前', '调工具前', '调工具后', '反复卡住时', '交付收尾前',
    ]);
    expect(screen.getByTestId('rule-slot-before_tool')).toHaveTextContent('改配置前先问我全局先问我');
    expect(panel.textContent).not.toMatch(/before_|after_|on_stuck|add_context/);

    fireEvent.click(screen.getByRole('switch', { name: '改配置前先问我' }));
    expect(onSaveRule).toHaveBeenCalledWith({ ...rules[0], enabled: false });
    fireEvent.click(screen.getByTestId('rule-record'));
    expect(screen.getByTestId('rule-record')).toHaveTextContent('第 1 轮运行过，退出码 0');
    expect(onSelectTurn).toHaveBeenCalledWith(1, { entryId: 'a1', ruleId: 'r2' });
    expect(onChangeTab).toHaveBeenCalledWith('inspect');
  });

  it('adds a rule where it acts: a reminder before the model, a check before delivery', () => {
    const onSaveRule = vi.fn();
    render(<PortholeDrawer {...drawer} entries={linearEntries} rules={[]} activeTab="rules" onSaveRule={onSaveRule} />);
    expect(screen.queryByTestId('add-rule-before_tool')).toBeNull();
    const fill = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });

    fireEvent.click(screen.getByTestId('add-rule-before_prompt'));
    fill('rule-name-input', '注释写中文');
    fireEvent.click(screen.getByTestId('save-rule-submit'));
    expect(onSaveRule).toHaveBeenLastCalledWith(expect.objectContaining({
      name: '注释写中文', slot: 'before_prompt', scope: 'global', actionKind: 'add_context', description: '注释写中文',
    }));
    expect(onSaveRule.mock.lastCall![0]).not.toHaveProperty('argv');

    fireEvent.click(screen.getByTestId('add-rule-before_stop'));
    fill('rule-name-input', '收尾检查');
    fireEvent.click(screen.getByTestId('save-rule-submit'));
    expect(screen.getByRole('alert')).toHaveTextContent('请填写要自动运行的检查命令');
    fill('rule-content-input', 'cargo check && rm -rf /');
    fireEvent.click(screen.getByTestId('save-rule-submit'));
    expect(screen.getByRole('alert')).toHaveTextContent('禁止 Shell 拼接符');
    expect(onSaveRule).toHaveBeenCalledTimes(1);
    fill('rule-content-input', 'cargo  check --quiet');
    fireEvent.click(screen.getByTestId('save-rule-submit'));
    expect(onSaveRule).toHaveBeenLastCalledWith(expect.objectContaining({
      slot: 'before_stop', actionKind: 'run', argv: ['cargo', 'check', '--quiet'], timeoutSecs: 30, maxTriggersPerRun: 2,
    }));
    expect(screen.queryByTestId('create-rule-form')).toBeNull();
  });

  it('draws one lane per fork, marks the conversation the model sees, and names unnamed forks', () => {
    const onJumpToEntry = vi.fn();
    const forked: SessionEntry[] = [
      ...linearEntries,
      { id: 'u2', parent: 'n2', ts: 4, type: 'user', text: '补测试' },
      { id: 'a2', parent: 'u2', ts: 5, type: 'assistant', text: 'ok', context: { buckets: [800, 700, 6000, 18500], cached_tokens: 0, limit_tokens: 128000 } },
      { id: 'f', parent: 'a1', ts: 6, type: 'notes', items: [], branch_label: '对话已分叉，磁盘文件保持原样' },
    ];
    const graph = (entries: SessionEntry[]) => branchGraph(entries, indexTurns(entries));
    expect(graph(forked).rows.map((r) => [r.entry.id, r.lane, r.sent])).toEqual([['u1', 0, true], ['u2', 0, true], ['f', 1, false]]);
    // The original lane counts as seen up to the turn that was forked, not beyond it.
    expect([...graph(forked).lineage]).toEqual([[1, 2], [0, 0]]);

    const { rerender } = render(
      <PortholeDrawer {...drawer} entries={forked} rules={rules} activeTab="branches" onJumpToEntry={onJumpToEntry} />,
    );
    expect(screen.getByTestId('porthole-tab-branches')).toHaveTextContent('分支 · 2');
    expect(screen.getAllByTestId('branch-turn').map((r) => r.textContent)).toEqual([
      '01重构 auth.rs模型请求 1 次24.6k', '02补测试模型请求 1 次26k', '还没有新的一轮从 01 分出当前',
    ]);
    expect(within(screen.getByTestId('branch-graph')).getAllByRole('listitem').slice(0, 2).map((r) => r.textContent)).toEqual(['原对话', '分支 B']);
    expect(screen.getByTestId('porthole-fork-btn')).toHaveTextContent('从 01 分叉');
    fireEvent.click(screen.getAllByTestId('branch-turn')[1]);
    expect(onJumpToEntry).toHaveBeenCalledWith(forked[3]);

    // Its first turn takes the row over, and a real name wins over the letter.
    const sent: SessionEntry[] = [...forked.slice(0, -1), { ...forked[5], branch_label: '原子版本号' },
      { id: 'u3', parent: 'f', ts: 7, type: 'user', text: '换个思路' }];
    expect(graph(sent).rows.map((r) => r.entry.id)).toEqual(['u1', 'u2', 'u3']);
    rerender(<PortholeDrawer {...drawer} entries={sent} rules={rules} activeTab="branches" />);
    expect(screen.getByTestId('branch-graph')).toHaveTextContent('原子版本号');
  });

  it('splits context window honestly and extracts file paths / diff body lines', () => {
    const shares = splitContextWindow(WORKSPACE_CONTEXT);
    expect(shares.usedPct).toBe(19);
    expect(shares.cachePct).toBe(78);
    expect(shares.cachedTokens).toBe(19188);
    expect(shares.freshTokens).toBe(5412);
    expect(shares.cachedLimitPct).toBeGreaterThan(14);
    expect(shares.freshLimitPct).toBeGreaterThan(4);

    expect(extractContextFilePath('read src/auth.rs (214L)')).toBe('src/auth.rs');
    expect(extractContextFilePath('edit src\\auth.rs (+42 -18)')).toBe('src\\auth.rs');
    expect(extractContextFilePath('cargo check --quiet (exit 0 · 1.2s)')).toBeNull();

    const diff = '--- a/src/auth.rs\n+++ b/src/auth.rs\n@@ -1,2 +1,2 @@\n-let a = 1;\n+let a = 2;\n context';
    expect(diffContentLines(diff)).toEqual(['-let a = 1;', '+let a = 2;']);
  });

  it('folds settled routine steps into one quiet disclosure line while keeping changes and failures expanded', () => {
    const client = createFixtureClient();
    const entries: SessionEntry[] = [
      { id: 'u1', parent: null, ts: 1, type: 'user', turn_index: 1, text: '重构鉴权' },
      {
        id: 'a1',
        parent: 'u1',
        ts: 2,
        type: 'assistant',
        turn_index: 1,
        thought: { summary: '先读锁实现再改成单飞' },
        text: '已完成重构。',
        hook_applied: [
          {
            ruleId: 'ask-cfg',
            ruleName: '改配置前先问我',
            slot: 'before_tool',
            kind: 'hint',
            summary: '改配置前先问我（本轮未触及配置文件）',
          },
        ],
        changes: [{ path: 'src/auth.rs', added: 10, removed: 2, source: 'starvessel' }],
      },
    ];

    render(
      <TurnStream
        sessionId="sess_test"
        entries={entries}
        sessionJsonlPath="~/.starvessel/sessions/test.jsonl"
        streamingEntryId={null}
        isRunning={false}
        selectedTurnIndex={1}
        lastUndoReport={null}
        onDismissUndoReport={vi.fn()}
        onSelectTurn={vi.fn()}
        onForkFromEntry={vi.fn()}
        onUndoTurn={vi.fn()}
        onSaveSteerAsRule={vi.fn()}
        onOpenDiff={vi.fn()}
        onUpdateNotes={vi.fn()}
        client={client}
        onNotify={vi.fn()}
      />,
    );

    // Routine process collapsed by default; answer and file change card are immediately visible
    const toggle = screen.getByTestId('process-summary-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('思考 · 1 条规则提醒');
    expect(screen.queryByText('先读锁实现再改成单飞')).toBeNull();
    expect(screen.getByTestId('starvessel-change-card')).toHaveTextContent('src/auth.rs');

    // Expanding reveals thought & deduplicated plain-language hook row (no `before_tool` leak)
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('先读锁实现再改成单飞')).toBeInTheDocument();
    const hookRow = screen.getByTestId('hook-applied-row');
    expect(hookRow).toHaveTextContent('调工具前');
    expect(hookRow).not.toHaveTextContent('before_tool');
    expect(hookRow.textContent).not.toContain('改配置前先问我　改配置前先问我');
  });

  it('roves tablist focus with ←/→/Home/End and stops propagation', () => {
    const onPick = vi.fn();
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    render(
      <div role="tablist" aria-label="t" onKeyDown={handleTabListKeyDown}>
        {['a', 'b', 'c'].map((id) => (
          <button key={id} type="button" role="tab" aria-selected={id === 'a'} onClick={() => onPick(id)}>
            {id}
          </button>
        ))}
      </div>,
    );
    const tabs = screen.getAllByRole('tab');
    tabs[0].focus();
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabs[1]);
    expect(onPick).toHaveBeenLastCalledWith('b');
    fireEvent.keyDown(tabs[1], { key: 'End' });
    expect(onPick).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(tabs[2], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabs[0]);
    expect(onWindowKey).not.toHaveBeenCalled();
    window.removeEventListener('keydown', onWindowKey);
  });
});

it('restores an unsent draft manually and renders legacy approvals as read-only history', () => {
  const client = createFixtureClient();
  const recover = vi.fn();
  const entries: SessionEntry[] = [
    { id: 'u', parent: null, ts: 1, type: 'user', text: '检查' },
    { id: 'm', parent: 'u', ts: 2, type: 'meta', queued_kind: 'follow_up', interrupted: false, text: '下次再做' },
    { id: 'f', parent: 'u', ts: 3, type: 'feedback', text: '工具格式有误' },
    { id: 'sent', parent: 'f', ts: 4, type: 'follow_up', text: '旧对话' },
    { id: 'p', parent: 'sent', ts: 5, type: 'assistant', peer_track: {
      trackId: 'p', peerId: 'test', peerName: 'Test', status: 'needs_confirm', pendingConfirmLabel: '旧请求', logs: ['起', '中', '止'],
      filesTouched: 0, filesPlanned: 0, elapsedSecs: 1, progressText: '检查中',
      handoffDir: '.', handoffSummary: '检查', usage: { kind: 'unknown' },
    } },
  ];
  render(
    <TurnStream
      sessionId="sess_test"
      entries={entries}
      onRecoverInput={recover}
      sessionJsonlPath="~/.starvessel/sessions/test.jsonl"
      streamingEntryId={null}
      isRunning={false}
      selectedTurnIndex={1}
      lastUndoReport={null}
      onDismissUndoReport={vi.fn()}
      onSelectTurn={vi.fn()}
      onForkFromEntry={vi.fn()}
      onUndoTurn={vi.fn()}
      onSaveSteerAsRule={vi.fn()}
      onOpenDiff={vi.fn()}
      onUpdateNotes={vi.fn()}
      client={client}
      onNotify={vi.fn()}
    />,
  );
  expect(screen.getByText('已取消')).toBeVisible();
  expect(screen.getByText('工具格式有误')).toBeVisible();
  expect(recover).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('放回输入框'));
  expect(recover).toHaveBeenCalledWith('下次再做');
  expect(screen.getByText('旧对话')).toBeVisible();
  const summary = screen.getByText(/Test 历史记录/);
  expect(summary).toHaveTextContent('结果不确定');
  fireEvent.click(summary);
  expect(screen.getByText('旧请求')).toBeVisible();
  expect(summary.closest('details')?.querySelector('button')).toBeNull();
  expect(screen.getByText('起 中 止')).toBeVisible();
});
