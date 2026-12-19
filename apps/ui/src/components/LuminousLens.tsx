import { useMemo, useState, type FormEvent } from 'react';
import {
  Check,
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
  ConfirmRequest,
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
  isRunning?: boolean;
  pendingConfirm?: ConfirmRequest | null;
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

/**
 * Distinct non-indigo colors for the 4 context buckets.
 * Indigo (`--sv-indigo`) remains strictly exclusive to Direction-B external peers.
 */
const BUCKET_VISUALS: Record<string, { color: string; order: number }> = {
  conversation: { color: 'var(--sv-conv)', order: 0 },
  files_and_tools: { color: 'var(--sv-amber)', order: 1 },
  rules_and_notes: { color: 'var(--sv-ok)', order: 2 },
  system: { color: 'var(--sv-ink-subtle)', order: 3 },
};

function formatK(tokens: number): string {
  if (tokens < 1000) return `${tokens}`;
  return tokens % 1000 === 0 ? `${tokens / 1000}k` : `${(tokens / 1000).toFixed(1)}k`;
}

export type PipelineStepStatus = 'done' | 'active' | 'tool' | 'muted';

export interface PipelineStepView {
  id: 'assemble' | 'reason' | 'tools' | 'reply';
  title: string;
  desc: string;
  metric: string;
  status: PipelineStepStatus;
  highlightMetric?: boolean;
}

export interface PipelineInput {
  beat: LoopBeat;
  context: ContextSnapshot;
  entries: SessionEntry[];
  selectedTurnIndex: number;
  workspace: string | null;
  rules: Rule[];
  isRunning: boolean;
  pendingConfirm: ConfirmRequest | null;
}

/**
 * Pure, testable derivation of the 4-step vertical loop pipeline for「这一轮怎么跑的」.
 */
export function deriveLoopPipeline({
  beat,
  context,
  entries,
  selectedTurnIndex,
  workspace,
  rules,
  isRunning,
  pendingConfirm,
}: PipelineInput): PipelineStepView[] {
  const turnMap = computeTurnNumbers(entries);
  const turnEntries = entries.filter((e) => {
    const t = turnMap.get(e.id) ?? e.turn_index;
    return t === selectedTurnIndex;
  });
  const totalTurns = Math.max(
    selectedTurnIndex,
    entries.filter((e) => e.type === 'user').length,
  );
  const hasAnyTurn = entries.some((e) => e.type === 'user') || context.totalTokens > 0;

  const assistantEntries = turnEntries.filter((e) => e.type === 'assistant');
  const latestAssistant = assistantEntries[assistantEntries.length - 1];
  const latestThought = [...assistantEntries].reverse().find((e) => e.thought?.summary)?.thought?.summary;
  const turnToolResults = turnEntries.filter((e) => e.type === 'tool_result');
  const turnChanges = turnEntries.flatMap((e) => e.changes ?? []);
  const turnHooks = turnEntries.flatMap((e) => e.hook_applied ?? []);
  const turnToolCallsCount = turnEntries.reduce((sum, e) => sum + (e.tool_calls?.length ?? 0), 0);

  const enabledRulesCount = rules.filter((r) => r.enabled).length;
  const hasFilesBucket = context.buckets.some((b) => b.key === 'files_and_tools' && b.tokens > 0);
  const hasRulesBucket = context.buckets.some((b) => b.key === 'rules_and_notes' && b.tokens > 0);

  // Step 1: Context Assembly
  const assembleActive = isRunning && beat.stage === 'assemble';
  const assembleStatus: PipelineStepStatus = assembleActive
    ? 'active'
    : hasAnyTurn
      ? 'done'
      : 'muted';
  let assembleDesc = '等待首轮发送后装配上下文';
  if (hasAnyTurn) {
    const parts: string[] = ['系统'];
    if (hasRulesBucket && enabledRulesCount > 0) parts.push(`${enabledRulesCount} 条规则`);
    if (hasFilesBucket) parts.push('已读文件');
    parts.push(`${Math.max(1, totalTurns)} 轮对话`);
    assembleDesc = `带入${parts.join('、')}`;
  }

  // Step 2: Model Reasoning
  const reasonActive = isRunning && beat.stage === 'reason';
  const pastReason =
    Boolean(latestThought) ||
    Boolean(latestAssistant?.text) ||
    turnToolResults.length > 0 ||
    beat.stage === 'check' ||
    beat.stage === 'act' ||
    beat.stage === 'next';
  const reasonStatus: PipelineStepStatus = reasonActive
    ? 'active'
    : hasAnyTurn && pastReason
      ? 'done'
      : 'muted';
  const reasonDesc = latestThought
    ? latestThought.length > 34
      ? `${latestThought.slice(0, 34)}…`
      : latestThought
    : reasonActive
      ? beat.headline || '正在推理并规划回复…'
      : hasAnyTurn && pastReason
        ? '已完成推理与方案规划'
        : '等待模型思考';

  // Step 3: Tools & Rules
  const svEditedFiles = turnChanges.filter((c) => c.source === 'starvessel');
  const toolActivityCount =
    Math.max(turnToolResults.length, turnToolCallsCount, svEditedFiles.length) + turnHooks.length;
  const toolsActive = Boolean(pendingConfirm) || (isRunning && (beat.stage === 'check' || beat.stage === 'act'));

  let toolsStatus: PipelineStepStatus = 'muted';
  let toolsDesc = workspace ? '本轮未调用工具与规则' : '纯对话模式，未调用工具';
  if (pendingConfirm) {
    toolsStatus = 'active';
    toolsDesc = `等待确认：${pendingConfirm.commandOrPath}`;
  } else if (toolsActive) {
    toolsStatus = 'active';
    toolsDesc = beat.headline || '正在执行工作区工具与规则…';
  } else if (toolActivityCount > 0) {
    toolsStatus = 'tool';
    const pieces: string[] = [];
    if (svEditedFiles.length > 0) {
      pieces.push(`改 ${svEditedFiles[0].path}`);
    } else if (turnToolResults.length > 0) {
      pieces.push(`调用 ${turnToolResults[0].tool_name ?? '工具'}`);
    }
    if (turnHooks.length > 0) {
      const h = turnHooks[0];
      pieces.push(h.kind === 'run' ? `规则跑 ${h.summary} ✓` : `触发 ${h.ruleName}`);
    }
    toolsDesc = pieces.join(' · ') || `已执行 ${toolActivityCount} 项工具与规则`;
  }

  // Step 4: Output / Reply
  const netDelta = context.turnDeltas.reduce((sum, d) => sum + d.tokensDelta, 0);
  const replyStreaming = isRunning && !pendingConfirm && (beat.stage === 'next' || Boolean(latestAssistant?.text));
  const replyDone = !isRunning && !pendingConfirm && Boolean(latestAssistant?.text);
  const replyStatus: PipelineStepStatus = replyStreaming
    ? 'active'
    : replyDone
      ? 'done'
      : 'muted';
  let replyDesc = '等待答复输出';
  if (replyStreaming) {
    replyDesc = '实时流式输出中…';
  } else if (replyDone) {
    replyDesc =
      svEditedFiles.length > 0
        ? '已生成改动卡（支持一键撤回）'
        : '已输出本轮完整答复';
  } else if (pendingConfirm) {
    replyDesc = '待确认后继续生成';
  }

  return [
    {
      id: 'assemble',
      title: '1. 装填上下文',
      desc: assembleDesc,
      metric: context.totalTokens > 0 ? formatK(context.totalTokens) : '0',
      status: assembleStatus,
    },
    {
      id: 'reason',
      title: '2. 模型思考',
      desc: reasonDesc,
      metric: reasonActive ? '思考中' : reasonStatus === 'done' ? '✓' : '–',
      status: reasonStatus,
    },
    {
      id: 'tools',
      title: '3. 工具与规则',
      desc: toolsDesc,
      metric:
        pendingConfirm
          ? '待确认'
          : toolActivityCount > 0
            ? `${toolActivityCount} 步`
            : '0',
      status: toolsStatus,
      highlightMetric: Boolean(pendingConfirm),
    },
    {
      id: 'reply',
      title: replyStreaming ? '4. 生成答复' : '4. 输出答复',
      desc: replyDesc,
      metric:
        netDelta !== 0
          ? formatTokenDelta(netDelta)
          : replyStreaming
            ? '输出中'
            : replyDone
              ? '✓'
              : '–',
      status: replyStatus,
      highlightMetric: replyStreaming,
    },
  ];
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
  isRunning = false,
  pendingConfirm = null,
  activeTab,
  onChangeTab,
  onClose,
  onRevealJsonl,
  onForkCurrent,
  onJumpToEntry,
  onSaveRule,
}: LuminousLensProps) {
  // Borderless context rows start collapsed by default for a calm, scannable readout
  const [openBuckets, setOpenBuckets] = useState<Record<string, boolean>>({});
  const [creatingRule, setCreatingRule] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [ruleSlot, setRuleSlot] = useState<RuleSlot>('before_stop');
  const [ruleAction, setRuleAction] = useState<RuleActionKind>('run');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleArgvText, setRuleArgvText] = useState('cargo check --quiet');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const usagePct = Math.min(
    100,
    Math.round((context.totalTokens / Math.max(1, context.limitTokens)) * 100),
  );
  const cachePct = Math.round(context.cacheHitRatio * 100);
  const branchNodes = useMemo(() => buildBranchTree(entries), [entries]);

  const pipelineSteps = useMemo(
    () =>
      deriveLoopPipeline({
        beat,
        context,
        entries,
        selectedTurnIndex,
        workspace: session.workspace,
        rules,
        isRunning,
        pendingConfirm,
      }),
    [beat, context, entries, selectedTurnIndex, session.workspace, rules, isRunning, pendingConfirm],
  );

  // Order buckets with non-empty first, then semantic order (conversation -> files -> rules -> system)
  const orderedBuckets = useMemo(() => {
    return [...context.buckets].sort((a, b) => {
      const aEmpty = a.tokens <= 0 ? 1 : 0;
      const bEmpty = b.tokens <= 0 ? 1 : 0;
      if (aEmpty !== bEmpty) return aEmpty - bEmpty;
      const aOrd = BUCKET_VISUALS[a.key]?.order ?? 9;
      const bOrd = BUCKET_VISUALS[b.key]?.order ?? 9;
      return aOrd - bOrd;
    });
  }, [context.buckets]);

  const nonZeroBuckets = useMemo(
    () => orderedBuckets.filter((b) => b.tokens > 0),
    [orderedBuckets],
  );
  const bucketSum = useMemo(
    () => Math.max(1, nonZeroBuckets.reduce((sum, b) => sum + b.tokens, 0)),
    [nonZeroBuckets],
  );

  const statusPill = pendingConfirm
    ? { label: '等待确认', tone: 'amber' as const }
    : isRunning
      ? {
          label: beat.stage === 'reason' ? '思考中' : beat.stage === 'act' ? '执行中' : '输出中',
          tone: 'amber' as const,
        }
      : context.totalTokens > 0 || entries.some((e) => e.type === 'assistant')
        ? { label: '已完成', tone: 'ok' as const }
        : { label: '就绪', tone: 'neutral' as const };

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
          className="sv-btn sv-btn-ghost sv-btn-icon"
          aria-label="关闭明窗透视"
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      {/* Panel body */}
      <div className="sv-scroll flex-1 min-h-0 p-4 space-y-5">
        {activeTab === 'context' && (
          <>
            {/* 1-Line Non-Wrapping Turn Meta Header */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
                <span className="text-[13px] sv-mono sv-tabular" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                  第 {String(selectedTurnIndex).padStart(2, '0')} 轮
                </span>
                <span
                  data-testid="lens-turn-status"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] whitespace-nowrap"
                  style={
                    statusPill.tone === 'amber'
                      ? {
                          backgroundColor: 'var(--sv-amber-wash)',
                          color: 'var(--sv-amber-ink)',
                          fontWeight: 600,
                        }
                      : statusPill.tone === 'ok'
                        ? {
                            backgroundColor: 'var(--sv-ok-wash)',
                            color: 'var(--sv-ok)',
                            fontWeight: 600,
                          }
                        : {
                            backgroundColor: 'var(--sv-card)',
                            color: 'var(--sv-ink-subtle)',
                          }
                  }
                >
                  {statusPill.tone === 'amber' && (
                    <span
                      className="inline-block w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--sv-amber)' }}
                      aria-hidden="true"
                    />
                  )}
                  {statusPill.tone === 'ok' && <Check size={10} aria-hidden="true" />}
                  {statusPill.label}
                </span>
              </div>

              <span
                className="sv-mono text-[11px] px-2 py-0.5 rounded-[5px] truncate max-w-[126px]"
                style={{
                  backgroundColor: 'var(--sv-hover)',
                  color: 'var(--sv-ink-muted)',
                }}
                title={session.model}
              >
                {session.model}
              </span>
            </div>

            {/* Section 1: 4-Step Vertical Loop Pipeline */}
            <section aria-label="这一轮怎么跑的" className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <h2 className="m-0 text-xs" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                  这一轮怎么跑的
                </h2>
                <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                  共 4 拍
                </span>
              </div>

              <ol
                data-testid="lens-loop-pipeline"
                className="m-0 list-none sv-pipeline-card"
              >
                {pipelineSteps.map((step) => (
                  <li
                    key={step.id}
                    data-testid={`pipeline-step-${step.id}`}
                    data-status={step.status}
                    className="sv-pipeline-step"
                  >
                    <span className="sv-pipeline-dot" data-status={step.status} aria-hidden="true">
                      {step.status === 'done'
                        ? '✓'
                        : step.status === 'tool'
                          ? '⚙'
                          : step.status === 'active'
                            ? '●'
                            : '–'}
                    </span>
                    <div className="min-w-0">
                      <div
                        className="text-[12.5px] leading-snug"
                        style={{
                          color: step.status === 'muted' ? 'var(--sv-ink-subtle)' : 'var(--sv-ink)',
                          fontWeight: step.status === 'muted' ? 400 : 600,
                        }}
                      >
                        {step.title}
                      </div>
                      <div
                        className="mt-0.5 text-[11.5px] leading-snug break-words"
                        style={{ color: 'var(--sv-ink-subtle)' }}
                      >
                        {step.desc}
                      </div>
                    </div>
                    <span
                      className="sv-mono sv-tabular text-[11.5px] shrink-0 pt-0.5"
                      style={{
                        color: step.highlightMetric ? 'var(--sv-amber-ink)' : 'var(--sv-ink-muted)',
                        fontWeight: step.highlightMetric ? 600 : 400,
                      }}
                    >
                      {step.metric}
                    </span>
                  </li>
                ))}
              </ol>
            </section>

            {/* Section 2: Simple Context Composition (Clean Bar + 4 Borderless Proportional Rows) */}
            <section aria-label="模型这一轮看见了什么" className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <h2 className="m-0 text-xs" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                  模型这一轮看见了什么
                </h2>
                <span className="sv-mono sv-tabular text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                  {usagePct}% 窗口
                </span>
              </div>

              <div className="sv-card rounded-[8px] p-3.5 space-y-3">
                {/* Total + Smart Cache Chip (never claims "已复用 0% (更快更省)") */}
                <div className="flex items-baseline justify-between gap-2">
                  <div className="sv-mono sv-tabular text-[18px] leading-none" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                    {formatK(context.totalTokens)}
                    <span className="ml-1 text-xs" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 400 }}>
                      / {formatK(context.limitTokens)}
                    </span>
                  </div>

                  <span
                    data-testid="lens-cache-chip"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] sv-tabular shrink-0"
                    style={
                      context.totalTokens > 0 && cachePct > 0
                        ? {
                            backgroundColor: 'var(--sv-ok-wash)',
                            color: 'var(--sv-ok)',
                            fontWeight: 600,
                          }
                        : {
                            backgroundColor: 'var(--sv-surface)',
                            color: 'var(--sv-ink-muted)',
                          }
                    }
                  >
                    {context.totalTokens === 0 ? (
                      '待发送'
                    ) : cachePct > 0 ? (
                      <>
                        <Zap size={11} aria-hidden="true" />
                        <span>缓存复用 {cachePct}%</span>
                      </>
                    ) : (
                      '首轮建缓存'
                    )}
                  </span>
                </div>

                {/* Clean 8px Segmented Bar (proportional to occupied tokens; zero indigo) */}
                <div
                  className="h-2 rounded-full overflow-hidden flex gap-0.5"
                  style={{ backgroundColor: 'var(--sv-surface)' }}
                  aria-hidden="true"
                >
                  {nonZeroBuckets.map((b) => {
                    const pct = Math.max(3, (b.tokens / bucketSum) * 100);
                    return (
                      <div
                        key={b.key}
                        style={{
                          width: `${pct}%`,
                          backgroundColor: BUCKET_VISUALS[b.key]?.color ?? 'var(--sv-ink-subtle)',
                        }}
                      />
                    );
                  })}
                </div>

                {/* 4 Borderless Proportional Rows (collapsed by default, click to expand) */}
                <div className="space-y-2">
                  {orderedBuckets.map((bucket) => {
                    const isEmpty = bucket.tokens <= 0;
                    const open = Boolean(openBuckets[bucket.key]);
                    const sharePct =
                      context.totalTokens > 0
                        ? Math.round((bucket.tokens / Math.max(1, bucketSum)) * 100)
                        : 0;
                    const dotColor = isEmpty
                      ? 'var(--sv-border-strong)'
                      : (BUCKET_VISUALS[bucket.key]?.color ?? 'var(--sv-ink-subtle)');
                    const expandable = bucket.preview.length > 0 && !isEmpty;

                    return (
                      <div key={bucket.key}>
                        <button
                          type="button"
                          data-testid={`ctx-bucket-${bucket.key}`}
                          aria-expanded={expandable ? open : undefined}
                          disabled={!expandable}
                          onClick={() => {
                            if (!expandable) return;
                            setOpenBuckets((prev) => ({
                              ...prev,
                              [bucket.key]: !prev[bucket.key],
                            }));
                          }}
                          className="w-full grid grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-2 py-0.5 text-left bg-transparent border-0 text-xs"
                          style={{
                            cursor: expandable ? 'pointer' : 'default',
                          }}
                        >
                          <span
                            className="inline-block w-2 h-2 rounded-full"
                            style={{ backgroundColor: dotColor }}
                            aria-hidden="true"
                          />
                          <span
                            className="inline-flex items-center gap-1 min-w-0 truncate"
                            style={{ color: isEmpty ? 'var(--sv-ink-subtle)' : 'var(--sv-ink)' }}
                          >
                            <span className="truncate">{bucket.label}</span>
                            {bucket.detailCount !== undefined && (
                              <span className="sv-mono sv-tabular text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                                ({bucket.detailCount})
                              </span>
                            )}
                            {expandable && (
                              <span style={{ color: 'var(--sv-ink-subtle)' }} aria-hidden="true">
                                {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                              </span>
                            )}
                          </span>
                          <span
                            className="sv-mono sv-tabular text-[11.5px] shrink-0"
                            style={{ color: isEmpty ? 'var(--sv-ink-subtle)' : 'var(--sv-ink-muted)' }}
                          >
                            {isEmpty ? '0' : `${formatK(bucket.tokens)} · ${sharePct}%`}
                          </span>
                        </button>

                        {open && expandable && (
                          <ul
                            data-testid={`ctx-bucket-detail-${bucket.key}`}
                            className="mt-1.5 mb-1 ml-3.5 pl-3 list-none space-y-1 text-[11px]"
                            style={{
                              borderInlineStart: '1.5px solid var(--sv-border)',
                              color: 'var(--sv-ink-muted)',
                            }}
                          >
                            {bucket.preview.map((line, i) => (
                              <li key={i} className="leading-snug break-words">
                                {line}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Section 3: Compact Turn Delta Card */}
            {context.turnDeltas.length > 0 && (
              <section aria-label="本轮新增上下文" className="sv-card rounded-[8px] px-3 py-2.5 space-y-1.5">
                {context.turnDeltas.map((d, i) => (
                  <div key={i} className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                      {d.label}
                    </span>
                    <span
                      className="sv-mono sv-tabular text-[11px] px-1.5 py-0.5 rounded-[4px] shrink-0"
                      style={{
                        backgroundColor: d.tokensDelta < 0 ? 'var(--sv-ok-wash)' : 'var(--sv-amber-wash)',
                        color: d.tokensDelta < 0 ? 'var(--sv-ok)' : 'var(--sv-amber-ink)',
                        fontWeight: 600,
                      }}
                    >
                      {formatTokenDelta(d.tokensDelta)}
                    </span>
                  </div>
                ))}
              </section>
            )}
          </>
        )}

        {activeTab === 'branches' && (
          <div className="space-y-3">
            <div className="sv-card rounded-[8px] p-3 space-y-2">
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

      {/* Quiet Footer: Local Plaintext JSONL */}
      <div
        className="shrink-0 px-4 py-2.5 border-t flex items-center justify-between gap-2 text-xs"
        style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
      >
        <span>本地明文记录</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 bg-transparent border-0 p-0 text-xs cursor-pointer hover:underline underline-offset-2"
          style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
          onClick={onRevealJsonl}
        >
          <span>打开 .jsonl</span>
          <ExternalLink size={11} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
