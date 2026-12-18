import { useMemo, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Cog,
  ExternalLink,
  GitBranch,
  MessageSquare,
  Plus,
  X,
  Zap,
} from 'lucide-react';
import type {
  ContextSnapshot,
  LoopBeat,
  Rule,
  RuleActionKind,
  RuleSlot,
  SessionEntry,
  SessionSummary,
} from '../core/client';
import { computeTurnNumbers, formatTokenDelta } from '../core/stream-reducer';

export type LensTab = 'context' | 'branches' | 'rules';

export interface LuminousLensProps {
  session: SessionSummary;
  entries: SessionEntry[];
  beat: LoopBeat;
  context: ContextSnapshot;
  rules: Rule[];
  selectedTurnIndex: number;
  activeTab: LensTab;
  onChangeTab: (tab: LensTab) => void;
  onClose: () => void;
  onRevealJsonl: () => void;
  onForkCurrent: () => void;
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

const BUCKET_COLORS = [
  'var(--sv-ink-subtle)',
  'var(--sv-amber)',
  'var(--sv-border-strong)',
  'var(--sv-ink-muted)',
];

function formatK(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : `${tokens}`;
}

interface BranchNode {
  entry: SessionEntry;
  turnNumber: number;
  depth: number;
  isForkChild: boolean;
}

function buildBranchTree(entries: SessionEntry[]): BranchNode[] {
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
  activeTab,
  onChangeTab,
  onClose,
  onRevealJsonl,
  onForkCurrent,
  onJumpToEntry,
  onSaveRule,
}: LuminousLensProps) {
  const [openBuckets, setOpenBuckets] = useState<Record<string, boolean>>({
    rules_and_notes: true,
  });
  const [creatingRule, setCreatingRule] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [ruleSlot, setRuleSlot] = useState<RuleSlot>('before_stop');
  const [ruleAction, setRuleAction] = useState<RuleActionKind>('run');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleArgvText, setRuleArgvText] = useState('cargo check --quiet');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const usagePct = Math.min(100, Math.round((context.totalTokens / Math.max(1, context.limitTokens)) * 100));
  const cachePct = Math.round(context.cacheHitRatio * 100);
  const branchNodes = useMemo(() => buildBranchTree(entries), [entries]);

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

  return (
    <aside
      aria-label="明窗透视面板"
      data-testid="luminous-lens-panel"
      className="flex flex-col min-h-0 border-l"
      style={{
        backgroundColor: 'var(--sv-surface)',
        borderColor: 'var(--sv-border)',
      }}
    >
      {/* Tabs + close button */}
      <div
        className="h-12 shrink-0 px-3 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div role="tablist" aria-label="明窗透视视图" className="flex items-center gap-1">
          {(
            [
              { id: 'context', label: '循环与上下文' },
              { id: 'branches', label: '思路分支' },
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
                className="px-2.5 py-1 rounded-[6px] text-xs border-0 cursor-pointer transition-colors"
                style={{
                  backgroundColor: active ? 'var(--sv-card)' : 'transparent',
                  color: active ? 'var(--sv-ink)' : 'var(--sv-ink-muted)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="sv-btn sv-btn-ghost"
          aria-label="关闭明窗透视"
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      {/* Panel body */}
      <div className="sv-scroll flex-1 min-h-0 p-4 space-y-4">
        {activeTab === 'context' && (
          <>
            <div className="flex items-center justify-between text-xs">
              <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                正在看：第{' '}
                <span className="sv-mono sv-tabular">{String(selectedTurnIndex).padStart(2, '0')}</span>{' '}
                轮 · 第 <span className="sv-mono sv-tabular">{beat.stepIndex}</span> 步
              </span>
              <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                {session.model}
              </span>
            </div>

            {/* 4-bucket context occupancy & KV-Cache reuse */}
            <section className="sv-card p-3 space-y-2.5" aria-label="上下文占用与缓存复用">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span style={{ color: 'var(--sv-ink-muted)' }}>上下文占用</span>
                <span className="sv-mono sv-tabular" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                  {formatK(context.totalTokens)} / {formatK(context.limitTokens)} ({usagePct}%)
                </span>
              </div>

              <div
                className="h-2 rounded-full overflow-hidden flex gap-px"
                style={{ backgroundColor: 'var(--sv-surface)' }}
                aria-hidden="true"
              >
                {context.buckets.map((b, idx) => {
                  const pct = Math.max(1.5, (b.tokens / Math.max(1, context.limitTokens)) * 100);
                  return (
                    <div
                      key={b.key}
                      style={{
                        width: `${pct}%`,
                        backgroundColor: BUCKET_COLORS[idx % BUCKET_COLORS.length],
                      }}
                    />
                  );
                })}
              </div>

              {context.totalTokens > 0 ? (
                <div
                  className="flex items-center gap-1.5 text-xs px-2 py-1 rounded-[4px]"
                  style={{
                    backgroundColor: 'var(--sv-ok-wash)',
                    color: 'var(--sv-ok)',
                  }}
                >
                  <Zap size={12} aria-hidden="true" />
                  <span className="sv-tabular" style={{ fontWeight: 600 }}>
                    已复用上轮缓存 {cachePct}%
                  </span>
                  <span style={{ color: 'var(--sv-ink-muted)' }}>（更快更省）</span>
                </div>
              ) : (
                <div
                  className="text-xs px-2 py-1 rounded-[4px]"
                  style={{
                    backgroundColor: 'var(--sv-surface)',
                    color: 'var(--sv-ink-subtle)',
                  }}
                >
                  等待首轮发送后装配 4 桶上下文与缓存统计
                </div>
              )}
            </section>

            {/* Turn deltas */}
            {context.turnDeltas.length > 0 && (
              <section className="space-y-1.5" aria-label="本轮新增上下文">
                <h2 className="m-0 text-xs" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                  这一轮新增了什么
                </h2>
                <ul className="m-0 p-0 list-none space-y-1">
                  {context.turnDeltas.map((d, i) => (
                    <li
                      key={i}
                      className="flex items-baseline gap-2 text-xs px-2.5 py-1.5 rounded-[4px]"
                      style={{ backgroundColor: 'var(--sv-card)', border: '1px solid var(--sv-border)' }}
                    >
                      <span
                        className="sv-mono sv-tabular shrink-0"
                        style={{
                          color: d.tokensDelta < 0 ? 'var(--sv-ok)' : 'var(--sv-amber-ink)',
                          fontWeight: 600,
                        }}
                      >
                        {formatTokenDelta(d.tokensDelta)}
                      </span>
                      <span className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                        {d.label}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* 4 plain-language context buckets */}
            <section className="space-y-1.5" aria-label="模型现在看见的 4 块内容">
              <h2 className="m-0 text-xs" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                模型现在看见的 4 块内容
              </h2>
              <div className="space-y-1">
                {context.buckets.map((bucket) => {
                  const open = Boolean(openBuckets[bucket.key]);
                  return (
                    <div key={bucket.key} className="sv-card overflow-hidden">
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() =>
                          setOpenBuckets((prev) => ({ ...prev, [bucket.key]: !prev[bucket.key] }))
                        }
                        className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-xs bg-transparent border-0 cursor-pointer"
                        style={{ color: 'var(--sv-ink)' }}
                      >
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          {open ? (
                            <ChevronDown size={13} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={13} aria-hidden="true" />
                          )}
                          <span className="truncate" style={{ fontWeight: 600 }}>
                            {bucket.label}
                          </span>
                          {bucket.detailCount !== undefined && (
                            <span className="sv-mono sv-tabular text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                              ({bucket.detailCount})
                            </span>
                          )}
                        </span>
                        <span className="sv-mono sv-tabular" style={{ color: 'var(--sv-ink-muted)' }}>
                          {formatK(bucket.tokens)}
                        </span>
                      </button>
                      {open && (
                        <ul
                          className="m-0 px-3 pb-2.5 pt-1 list-disc pl-6 space-y-1 text-[11px] border-t"
                          style={{
                            borderColor: 'var(--sv-border)',
                            color: 'var(--sv-ink-muted)',
                          }}
                        >
                          {bucket.preview.map((line, i) => (
                            <li key={i}>{line}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Why this step */}
            {beat.rationale && (
              <section className="space-y-1.5" aria-label="这一步为什么这样做">
                <h2 className="m-0 text-xs" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                  这一步为什么这样做
                </h2>
                <p
                  className="m-0 p-3 sv-card text-xs leading-[1.6]"
                  style={{ color: 'var(--sv-ink-muted)' }}
                >
                  {beat.rationale}
                </p>
              </section>
            )}
          </>
        )}

        {activeTab === 'branches' && (
          <div className="space-y-3">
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
                  从当前轮分叉 (⌘⇧F)
                </button>
              </div>
              <p className="m-0 text-xs leading-[1.5]" style={{ color: 'var(--sv-ink-muted)' }}>
                点击分叉仅在本地 JSONL v1 会话树上衍生新节点，磁盘文件保持原样；点击下方任意节点可立即跳转定位。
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
                          {turnNumber > 0 ? `第 ${String(turnNumber).padStart(2, '0')} 轮 · ` : '分叉点 · '}
                          {entry.id}
                        </span>
                        {entry.branch_label && (
                          <span
                            className="text-[11px] px-1.5 py-0.5 rounded-[4px]"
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
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="m-0 text-[11px] leading-[1.5]" style={{ color: 'var(--sv-ink-muted)' }}>
                冻结 5 槽规则（项目级禁用 <code className="sv-mono">allow</code>，<code className="sv-mono">run</code> 严限静态 argv）。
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
                    className="w-full px-2 py-1.5 rounded-[6px] text-xs"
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
                      className="w-full px-2 py-1.5 rounded-[6px] text-xs"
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
                      className="w-full px-2 py-1.5 rounded-[6px] text-xs"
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
                      className="w-full px-2 py-1.5 rounded-[6px] sv-mono text-xs"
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
                      className="w-full px-2 py-1.5 rounded-[6px] text-xs"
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
                    <div className="text-xs px-2.5 py-1.5" style={{ color: 'var(--sv-ink-subtle)' }}>
                      无挂载规则
                    </div>
                  ) : (
                    slotRules.map((rule) => (
                      <div key={rule.id} className="sv-card p-2.5 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            {rule.actionKind === 'run' ? (
                              <Cog size={12} aria-hidden="true" style={{ color: 'var(--sv-ok)' }} />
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
                            className="px-1.5 py-0.5 rounded-[4px]"
                            style={{ backgroundColor: 'var(--sv-surface)', color: 'var(--sv-ink-muted)' }}
                          >
                            {rule.scope === 'global' ? '全局' : '项目 · 哈希已确认'}
                          </span>
                          <span
                            className="sv-mono px-1.5 py-0.5 rounded-[4px]"
                            style={{ backgroundColor: 'var(--sv-surface)', color: 'var(--sv-ink-muted)' }}
                          >
                            {rule.actionKind}
                          </span>
                        </div>
                        {rule.argv && (
                          <div
                            className="sv-mono text-[11px] px-2 py-1 rounded-[4px] truncate"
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

      {/* Footer: Open local .jsonl session file */}
      <div
        className="shrink-0 p-3 border-t"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <button
          type="button"
          className="sv-btn w-full justify-between text-xs"
          onClick={onRevealJsonl}
        >
          <span className="truncate">打开本地 .jsonl 会话文件</span>
          <ExternalLink size={12} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
