import { useMemo, useState, type FormEvent } from 'react';
import {
  Cog,
  ExternalLink,
  GitBranch,
  Maximize2,
  MessageSquare,
  Minimize2,
  Play,
  Plus,
  Square,
  X,
} from 'lucide-react';
import type {
  ConfirmRequest,
  ContextSnapshot,
  LoopBeat,
  Rule,
  RuleActionKind,
  RuleSlot,
  SessionEntry,
  SessionSummary,
} from '../core/client';
import { computeTurnNumbers } from '../core/stream-reducer';
import { FullscreenLensBody, type BranchNodeItem } from './FullscreenLensBody';
import { LoopKineticStage, useKineticPlayback } from './LoopKineticStage';

export type LensTab = 'context' | 'branches' | 'rules';

export interface LuminousLensProps {
  session: SessionSummary;
  entries: SessionEntry[];
  beat: LoopBeat;
  context: ContextSnapshot;
  rules: Rule[];
  selectedTurnIndex: number;
  isRunning?: boolean;
  pendingConfirm?: ConfirmRequest | null;
  expanded?: boolean;
  macOverlay?: boolean;
  activeTab: LensTab;
  onChangeTab: (tab: LensTab) => void;
  onToggleExpand?: () => void;
  onSelectTurn?: (turnIndex: number) => void;
  onClose: () => void;
  onRevealJsonl: () => void;
  onRevealPath?: (path: string) => void;
  onForkCurrent: () => void;
  onForkFromEntry?: (entryId: string) => void;
  onJumpToEntry: (entry: SessionEntry) => void;
  onSaveRule: (rule: Rule) => void;
}

const SLOT_LABELS: Record<RuleSlot, string> = {
  before_prompt: '① 发给模型前 (before_prompt)',
  before_tool: '② 调工具前 (before_tool)',
  after_tool: '③ 调工具后 (after_tool)',
  on_stuck: '④ 反复卡住时 (on_stuck)',
  before_stop: '⑤ 交付收尾前 (before_stop)',
};

/** Frozen 5 Slot × Action matrix from docs/blueprint.md §3.3 */
const ALLOWED_ACTIONS_BY_SLOT: Record<RuleSlot, { value: RuleActionKind; label: string }[]> = {
  before_prompt: [{ value: 'add_context', label: '💬 追加上下文提醒 (add_context)' }],
  before_tool: [
    { value: 'ask', label: '💬 触发确认卡 (ask)' },
    { value: 'skip', label: '💬 跳过工具调用 (skip)' },
    { value: 'allow', label: '💬 全局自动放行 (allow · 仅全局)' },
    { value: 'edit_args', label: '💬 修改参数重验 (edit_args)' },
  ],
  after_tool: [
    { value: 'add_hint', label: '💬 追加提醒 (add_hint)' },
    { value: 'run', label: '⚙️ 确定性静态命令 (run · argv)' },
  ],
  on_stuck: [
    { value: 'continue_with_hint', label: '💬 提醒换思路继续 (continue_with_hint)' },
    { value: 'pause', label: '💬 暂停等待点拨 (pause)' },
  ],
  before_stop: [
    { value: 'continue_with_hint', label: '💬 收尾前自检提醒 (continue_with_hint)' },
    { value: 'run', label: '⚙️ 确定性静态校验 (run · argv)' },
    { value: 'pause', label: '💬 交付前暂停确认 (pause)' },
  ],
};

function buildBranchTree(entries: SessionEntry[]): BranchNodeItem[] {
  const turnNumbers = computeTurnNumbers(entries);
  const relevant = entries.filter(
    (e) => e.type === 'user' || (e.type === 'notes' && Boolean(e.branch_label)),
  );
  const seenParents = new Set<string>();
  return relevant.map((entry) => {
    const isForkChild =
      Boolean(entry.branch_label) || (entry.parent !== null && seenParents.has(entry.parent));
    if (entry.parent) seenParents.add(entry.parent);
    return {
      entry,
      turnNumber: turnNumbers.get(entry.id) ?? entry.turn_index ?? 0,
      depth: isForkChild ? 1 : 0,
      isForkChild,
    };
  });
}

export function LuminousLens({
  session,
  entries,
  beat,
  context,
  rules,
  selectedTurnIndex,
  isRunning = false,
  pendingConfirm = null,
  expanded = false,
  macOverlay = false,
  activeTab,
  onChangeTab,
  onToggleExpand,
  onSelectTurn,
  onClose,
  onRevealJsonl,
  onRevealPath,
  onForkCurrent,
  onForkFromEntry,
  onJumpToEntry,
  onSaveRule,
}: LuminousLensProps) {
  const [creatingRule, setCreatingRule] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [ruleSlot, setRuleSlot] = useState<RuleSlot>('before_stop');
  const [ruleAction, setRuleAction] = useState<RuleActionKind>('run');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleArgvText, setRuleArgvText] = useState('cargo check --quiet');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const playback = useKineticPlayback(session.id, selectedTurnIndex);
  const branchNodes = useMemo(() => buildBranchTree(entries), [entries]);
  const totalTurns = useMemo(
    () => Math.max(1, selectedTurnIndex, entries.filter((e) => e.type === 'user').length),
    [entries, selectedTurnIndex],
  );
  const turnIndices = useMemo(
    () => Array.from({ length: totalTurns }, (_, idx) => idx + 1).slice(-5),
    [totalTurns],
  );

  const handleSlotChange = (nextSlot: RuleSlot) => {
    setRuleSlot(nextSlot);
    const firstAllowed = ALLOWED_ACTIONS_BY_SLOT[nextSlot][0].value;
    setRuleAction(firstAllowed);
    setRuleError(null);
  };

  const handleCreateRule = (e: FormEvent) => {
    e.preventDefault();
    const name = ruleName.trim();
    if (!name) {
      setRuleError('请填写规则名称');
      return;
    }

    let argv: string[] | undefined;
    if (ruleAction === 'run') {
      const raw = ruleArgvText.trim();
      if (!raw) {
        setRuleError('确定性 run 规则必须提供静态 argv 参数数组');
        return;
      }
      if (/[|&;`$()<>]/.test(raw)) {
        setRuleError('安全红线：禁止 Shell 拼接符（| && ; $()），请仅填静态命令参数');
        return;
      }
      argv = raw.split(/\s+/).filter(Boolean);
    }

    const newRule: Rule = {
      id: `rule-${Date.now().toString(16).slice(-5)}`,
      name,
      slot: ruleSlot,
      scope: 'global',
      enabled: true,
      actionKind: ruleAction,
      description: ruleDesc.trim() || (argv ? `静态执行 ${argv.join(' ')}` : name),
      argv,
      timeoutSecs: ruleAction === 'run' ? 30 : undefined,
      maxTriggersPerRun: ruleAction === 'run' ? 2 : undefined,
    };

    onSaveRule(newRule);
    setRuleName('');
    setRuleDesc('');
    setRuleError(null);
    setCreatingRule(false);
  };

  /* ================= FULLSCREEN OBSERVATORY MODE ================= */
  if (expanded) {
    return (
      <section
        aria-label="明窗全窗口全景模式"
        data-testid="luminous-lens-panel"
        data-expanded="true"
        className="sv-lens-shell flex flex-col min-h-0 min-w-0"
        style={{ backgroundColor: 'var(--sv-bg)' }}
      >
        {/* Fullscreen 48px TopBar with macOS Overlay traffic-light clearance & drag region */}
        <header
          data-tauri-drag-region
          className="h-12 shrink-0 pr-5 border-b grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3"
          style={{
            backgroundColor: 'var(--sv-stage)',
            borderColor: 'var(--sv-border)',
            paddingInlineStart: macOverlay ? '84px' : '18px',
          }}
        >
          {/* Left: Crumb + Cross-Turn Switcher */}
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-center gap-2 text-[13px] min-w-0" style={{ color: 'var(--sv-ink-muted)' }}>
              <span
                className="inline-flex items-center justify-center w-4 h-4 rounded-[2px] sv-mono text-[10px] shrink-0"
                style={{ backgroundColor: 'var(--sv-ink)', color: 'var(--sv-bg)', fontWeight: 600 }}
                aria-hidden="true"
              >
                ◎
              </span>
              <strong className="shrink-0" style={{ color: 'var(--sv-ink)' }}>
                明窗全景
              </strong>
              <span aria-hidden="true">/</span>
              <span className="truncate">{session.title}</span>
            </div>

            {onSelectTurn && (
              <div
                data-testid="fs-turn-nav"
                role="group"
                aria-label="切换轮次"
                className="inline-flex items-center rounded-[3px] border overflow-hidden sv-mono shrink-0"
                style={{ borderColor: 'var(--sv-border-strong)', backgroundColor: 'var(--sv-bg)' }}
              >
                {turnIndices.map((t) => {
                  const active = t === selectedTurnIndex;
                  return (
                    <button
                      key={t}
                      type="button"
                      data-testid={`fs-turn-btn-${t}`}
                      aria-pressed={active}
                      onClick={() => onSelectTurn(t)}
                      className="px-2.5 py-0.5 text-[11.5px] border-0 border-r last:border-r-0 cursor-pointer sv-tabular"
                      style={{
                        borderColor: 'var(--sv-border)',
                        backgroundColor: active ? 'var(--sv-ink)' : 'transparent',
                        color: active ? 'var(--sv-bg)' : 'var(--sv-ink-muted)',
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      T{String(t).padStart(2, '0')}
                      {active ? ' ●' : ''}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Center: Swiss Underline Tabs */}
          <div role="tablist" aria-label="明窗全景视图" className="flex items-center gap-6 h-12">
            {(
              [
                { id: 'context', label: '循环与上下文', badge: null },
                { id: 'branches', label: '思路分支', badge: `${branchNodes.length}` },
                { id: 'rules', label: '规则轨道', badge: '5 槽' },
              ] as const
            ).map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  data-testid={`lens-tab-${item.id}`}
                  aria-selected={active}
                  onClick={() => onChangeTab(item.id)}
                  className="sv-swiss-tab gap-1.5"
                >
                  <span>{item.label}</span>
                  {item.badge && (
                    <span
                      className="sv-mono text-[10px] px-1.5 py-0.5 rounded-[2px]"
                      style={{ backgroundColor: 'var(--sv-hover)', color: 'var(--sv-ink-muted)' }}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Right: Play/Stop Capsule + Collapse to Sidebar + Close */}
          <div className="flex items-center justify-end gap-2 shrink-0">
            {activeTab === 'context' && (
              <button
                type="button"
                data-testid="kinetic-play-btn"
                data-playing={playback.isPlaying ? 'true' : 'false'}
                className="sv-play-pill"
                onClick={playback.togglePlayback}
              >
                {playback.isPlaying ? (
                  <>
                    <Square size={10} fill="currentColor" aria-hidden="true" />
                    <span>停止演示 · {playback.activeBeat}/4</span>
                  </>
                ) : (
                  <>
                    <Play size={10} fill="currentColor" aria-hidden="true" />
                    <span>演示本轮</span>
                  </>
                )}
              </button>
            )}

            {onToggleExpand && (
              <button
                type="button"
                data-testid="lens-collapse-btn"
                className="sv-btn text-xs sv-mono"
                style={{ fontWeight: 600 }}
                onClick={onToggleExpand}
                title="收起为 348px 侧栏 (Esc / ⌘⇧.)"
              >
                <Minimize2 size={12} aria-hidden="true" />
                收起侧栏
              </button>
            )}

            <button
              type="button"
              className="sv-btn sv-btn-icon"
              aria-label="关闭明窗透视"
              title="关闭明窗透视 (⌘.)"
              onClick={onClose}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </header>

        <FullscreenLensBody
          activeTab={activeTab}
          session={session}
          entries={entries}
          beat={beat}
          context={context}
          rules={rules}
          selectedTurnIndex={selectedTurnIndex}
          isRunning={isRunning}
          pendingConfirm={pendingConfirm}
          playback={playback}
          branchNodes={branchNodes}
          onSelectTurn={(t) => onSelectTurn?.(t)}
          onRevealJsonl={onRevealJsonl}
          onRevealPath={(p) => onRevealPath?.(p)}
          onForkCurrent={onForkCurrent}
          onForkFromEntry={(id) => (onForkFromEntry ? onForkFromEntry(id) : onForkCurrent())}
          onJumpToEntry={(entry) => {
            onToggleExpand?.();
            onJumpToEntry(entry);
          }}
          onSaveRule={onSaveRule}
          allowedActionsBySlot={ALLOWED_ACTIONS_BY_SLOT}
        />
      </section>
    );
  }

  /* ================= COMPACT 348PX SIDEBAR MODE ================= */
  return (
    <aside
      aria-label="明窗透视面板"
      data-testid="luminous-lens-panel"
      data-expanded="false"
      className="sv-lens-shell flex flex-col min-h-0 border-l"
      style={{
        backgroundColor: 'var(--sv-stage)',
        borderColor: 'var(--sv-border)',
      }}
    >
      {/* Swiss Hairline Underline Tabs + Expand Fullscreen (⤢) + Close Button */}
      <div
        className="h-12 shrink-0 px-[18px] border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div role="tablist" aria-label="明窗透视视图" className="flex items-center gap-[18px] h-full">
          {(
            [
              { id: 'context', label: '循环与上下文' },
              { id: 'branches', label: '分支' },
              { id: 'rules', label: '规则' },
            ] as const
          ).map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                data-testid={`lens-tab-${item.id}`}
                aria-selected={active}
                onClick={() => onChangeTab(item.id)}
                className="sv-swiss-tab"
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {onToggleExpand && (
            <button
              type="button"
              data-testid="lens-expand-btn"
              className="sv-btn sv-btn-ghost sv-btn-icon"
              aria-label="展开明窗全景 (⌘⇧.)"
              title="展开全窗口 (⌘⇧.)"
              onClick={onToggleExpand}
            >
              <Maximize2 size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="sv-btn sv-btn-ghost sv-btn-icon"
            aria-label="关闭明窗透视"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Transparent Stage Body (Zero Nested Cards on Context Tab) */}
      <div className="sv-scroll flex-1 min-h-0">
        {activeTab === 'context' && (
          <LoopKineticStage
            session={session}
            entries={entries}
            beat={beat}
            context={context}
            rules={rules}
            selectedTurnIndex={selectedTurnIndex}
            isRunning={isRunning}
            pendingConfirm={pendingConfirm}
            playbackOverride={playback}
          />
        )}

        {activeTab === 'branches' && (
          <div className="p-[18px] space-y-3">
            <div className="sv-card p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs" style={{ fontWeight: 600 }}>
                  O(1) 无损会话树分叉
                </span>
                <button
                  type="button"
                  data-testid="lens-fork-btn"
                  className="sv-btn text-xs"
                  onClick={onForkCurrent}
                >
                  <GitBranch size={12} aria-hidden="true" />
                  从当前轮分叉
                </button>
              </div>
              <p className="m-0 text-xs leading-[1.5]" style={{ color: 'var(--sv-ink-muted)' }}>
                点击分叉仅在本地 JSONL v1 会话树上衍生新节点，磁盘文件保持原样；点击下方节点即可跳转定位。
              </p>
            </div>

            <ol className="m-0 p-0 list-none space-y-1.5" aria-label="因果分叉树节点">
              {branchNodes.map(({ entry, turnNumber, depth, isForkChild }) => {
                const isSelected = turnNumber > 0 && turnNumber === selectedTurnIndex;
                return (
                  <li key={entry.id} style={{ paddingInlineStart: depth > 0 ? '14px' : '0px' }}>
                    <button
                      type="button"
                      onClick={() => onJumpToEntry(entry)}
                      className="w-full text-left sv-card px-3 py-2 text-xs space-y-0.5 cursor-pointer transition-colors"
                      style={{
                        borderColor: isSelected
                          ? 'var(--sv-amber-border)'
                          : isForkChild
                            ? 'var(--sv-border-strong)'
                            : 'var(--sv-border)',
                        backgroundColor: isSelected ? 'var(--sv-amber-wash)' : 'var(--sv-card)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="sv-mono sv-tabular"
                          style={{
                            color: isSelected ? 'var(--sv-amber-ink)' : 'var(--sv-ink)',
                            fontWeight: 600,
                          }}
                        >
                          {isForkChild ? '⑂ ' : ''}
                          {turnNumber > 0 ? `TURN ${String(turnNumber).padStart(2, '0')} · ` : '分叉点 · '}
                          {entry.id}
                        </span>
                        {entry.branch_label && (
                          <span
                            className="text-[11px] px-1.5 py-0.5 rounded-[2px]"
                            style={{ backgroundColor: 'var(--sv-surface)', color: 'var(--sv-ink-muted)' }}
                          >
                            {entry.branch_label}
                          </span>
                        )}
                      </div>
                      <div className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                        {entry.text ?? entry.branch_label ?? '会话分叉节点'}
                      </div>
                      {entry.parent && (
                        <div className="sv-mono text-[10px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                          parent: {entry.parent}
                        </div>
                      )}
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        )}

        {activeTab === 'rules' && (
          <div className="p-[18px] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="m-0 text-[11px] leading-[1.5]" style={{ color: 'var(--sv-ink-muted)' }}>
                5 槽规则（项目级禁用 <code className="sv-mono">allow</code>，<code className="sv-mono">run</code> 严限静态 argv）。
              </p>
              <button
                type="button"
                data-testid="add-rule-toggle-btn"
                className="sv-btn text-xs shrink-0"
                onClick={() => setCreatingRule((v) => !v)}
              >
                <Plus size={12} aria-hidden="true" />
                {creatingRule ? '取消' : '加一条规则'}
              </button>
            </div>

            {creatingRule && (
              <form
                onSubmit={handleCreateRule}
                data-testid="create-rule-form"
                className="sv-card p-3 space-y-2 text-xs"
                style={{ borderColor: 'var(--sv-amber-border)' }}
              >
                <div className="space-y-1">
                  <label htmlFor="sv-rule-name" className="block text-[11px]" style={{ fontWeight: 600 }}>
                    规则名称
                  </label>
                  <input
                    id="sv-rule-name"
                    data-testid="rule-name-input"
                    type="text"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    placeholder="例如：提交前运行 cargo clippy"
                    className="w-full px-2 py-1.5 rounded-[3px] text-xs"
                    style={{
                      backgroundColor: 'var(--sv-bg)',
                      border: '1px solid var(--sv-border-strong)',
                      color: 'var(--sv-ink)',
                    }}
                  />
                </div>

                <div className="grid grid-cols-1 gap-2">
                  <div className="space-y-1">
                    <label htmlFor="sv-rule-slot" className="block text-[11px]" style={{ fontWeight: 600 }}>
                      挂点（5 槽）
                    </label>
                    <select
                      id="sv-rule-slot"
                      value={ruleSlot}
                      onChange={(e) => handleSlotChange(e.target.value as RuleSlot)}
                      className="w-full px-2 py-1.5 rounded-[3px] text-xs"
                      style={{
                        backgroundColor: 'var(--sv-bg)',
                        border: '1px solid var(--sv-border-strong)',
                        color: 'var(--sv-ink)',
                      }}
                    >
                      {(Object.keys(SLOT_LABELS) as RuleSlot[]).map((slot) => (
                        <option key={slot} value={slot}>
                          {SLOT_LABELS[slot]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="sv-rule-action" className="block text-[11px]" style={{ fontWeight: 600 }}>
                      合法动作（冻结契约）
                    </label>
                    <select
                      id="sv-rule-action"
                      value={ruleAction}
                      onChange={(e) => setRuleAction(e.target.value as RuleActionKind)}
                      className="w-full px-2 py-1.5 rounded-[3px] text-xs"
                      style={{
                        backgroundColor: 'var(--sv-bg)',
                        border: '1px solid var(--sv-border-strong)',
                        color: 'var(--sv-ink)',
                      }}
                    >
                      {ALLOWED_ACTIONS_BY_SLOT[ruleSlot].map((act) => (
                        <option key={act.value} value={act.value}>
                          {act.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {ruleAction === 'run' ? (
                  <div className="space-y-1">
                    <label htmlFor="sv-rule-argv" className="block text-[11px]" style={{ fontWeight: 600 }}>
                      静态 argv（空格分词，零 Shell 拼接 · 30s 超时 · 最多 2 次）
                    </label>
                    <input
                      id="sv-rule-argv"
                      data-testid="rule-argv-input"
                      type="text"
                      value={ruleArgvText}
                      onChange={(e) => setRuleArgvText(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-[3px] sv-mono text-xs"
                      style={{
                        backgroundColor: 'var(--sv-bg)',
                        border: '1px solid var(--sv-border-strong)',
                        color: 'var(--sv-ink)',
                      }}
                    />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label htmlFor="sv-rule-desc" className="block text-[11px]" style={{ fontWeight: 600 }}>
                      规则说明 / 提醒内容
                    </label>
                    <input
                      id="sv-rule-desc"
                      type="text"
                      value={ruleDesc}
                      onChange={(e) => setRuleDesc(e.target.value)}
                      placeholder="用一句白话告诉模型何时遵循什么约定"
                      className="w-full px-2 py-1.5 rounded-[3px] text-xs"
                      style={{
                        backgroundColor: 'var(--sv-bg)',
                        border: '1px solid var(--sv-border-strong)',
                        color: 'var(--sv-ink)',
                      }}
                    />
                  </div>
                )}

                {ruleError && (
                  <p className="m-0 text-[11px]" role="alert" style={{ color: 'var(--sv-danger)' }}>
                    {ruleError}
                  </p>
                )}

                <div className="flex justify-end gap-1.5 pt-1">
                  <button type="button" className="sv-btn text-xs" onClick={() => setCreatingRule(false)}>
                    取消
                  </button>
                  <button type="submit" data-testid="save-rule-submit" className="sv-btn sv-btn-amber text-xs">
                    保存为明文规则
                  </button>
                </div>
              </form>
            )}

            {(Object.keys(SLOT_LABELS) as RuleSlot[]).map((slot) => {
              const slotRules = rules.filter((r) => r.slot === slot);
              return (
                <section key={slot} className="space-y-1.5">
                  <h2 className="m-0 text-[11px] sv-mono" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                    {SLOT_LABELS[slot]}
                  </h2>
                  {slotRules.length === 0 ? (
                    <div className="text-xs px-2 py-1" style={{ color: 'var(--sv-ink-subtle)' }}>
                      无挂载规则
                    </div>
                  ) : (
                    slotRules.map((rule) => (
                      <div key={rule.id} className="sv-card p-2.5 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            {rule.actionKind === 'run' ? (
                              <Cog size={12} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
                            ) : (
                              <MessageSquare size={12} aria-hidden="true" style={{ color: 'var(--sv-ink-muted)' }} />
                            )}
                            <span className="truncate" style={{ fontWeight: 600 }}>
                              {rule.name}
                            </span>
                          </span>
                          <label className="inline-flex items-center gap-1 cursor-pointer shrink-0">
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              onChange={() => onSaveRule({ ...rule, enabled: !rule.enabled })}
                            />
                            <span className="text-[11px]" style={{ color: 'var(--sv-ink-muted)' }}>
                              {rule.enabled ? '启用' : '停用'}
                            </span>
                          </label>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span
                            className="px-1.5 py-0.5 rounded-[2px]"
                            style={{ backgroundColor: 'var(--sv-surface)', color: 'var(--sv-ink-muted)' }}
                          >
                            {rule.scope === 'global' ? '全局' : '项目 · 哈希已确认'}
                          </span>
                          <span
                            className="sv-mono px-1.5 py-0.5 rounded-[2px]"
                            style={{ backgroundColor: 'var(--sv-surface)', color: 'var(--sv-ink-muted)' }}
                          >
                            {rule.actionKind}
                          </span>
                        </div>
                        {rule.argv && (
                          <div
                            className="sv-mono text-[11px] px-2 py-1 rounded-[2px] truncate"
                            style={{
                              backgroundColor: 'var(--sv-surface)',
                              color: 'var(--sv-ink)',
                            }}
                          >
                            argv: [{rule.argv.map((a) => `"${a}"`).join(', ')}]
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>

      {/* Quiet 44px Architectural Footer: Model Slug + .jsonl ↗ */}
      <div
        className="h-11 shrink-0 px-[18px] border-t flex items-center justify-between gap-2 text-[11.5px] sv-mono"
        style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
      >
        <span className="truncate" title={session.model}>
          {session.model}
        </span>
        <button
          type="button"
          className="inline-flex items-center gap-1 bg-transparent border-0 p-0 text-[11.5px] sv-mono cursor-pointer hover:underline underline-offset-2 shrink-0"
          style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
          onClick={onRevealJsonl}
        >
          <span>.jsonl</span>
          <ExternalLink size={11} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
