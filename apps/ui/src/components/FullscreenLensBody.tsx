import { useMemo, useState, type FormEvent } from 'react';
import {
  ExternalLink,
  GitBranch,
  Pin,
  Plus,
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
import { computeTurnNumbers, formatTokenDelta, getLatestNotes } from '../core/stream-reducer';
import {
  deriveCrossTurnCacheTrend,
  deriveKineticLoopModel,
  formatTokensCompact,
  type KineticBeatNum,
  type KineticPlaybackController,
} from './LoopKineticStage';

export type BucketKey = 'system' | 'rules_and_notes' | 'files_and_tools' | 'conversation';

export interface BranchNodeItem {
  entry: SessionEntry;
  turnNumber: number;
  depth: number;
  isForkChild: boolean;
}

export interface FullscreenLensBodyProps {
  activeTab: 'context' | 'branches' | 'rules';
  session: SessionSummary;
  entries: SessionEntry[];
  beat: LoopBeat;
  context: ContextSnapshot;
  rules: Rule[];
  selectedTurnIndex: number;
  isRunning: boolean;
  pendingConfirm: ConfirmRequest | null;
  playback: KineticPlaybackController;
  branchNodes: BranchNodeItem[];
  onSelectTurn: (turnIndex: number) => void;
  onRevealJsonl: () => void;
  onRevealPath: (path: string) => void;
  onForkCurrent: () => void;
  onForkFromEntry: (entryId: string) => void;
  onJumpToEntry: (entry: SessionEntry) => void;
  onSaveRule: (rule: Rule) => void;
  allowedActionsBySlot: Record<RuleSlot, { value: RuleActionKind; label: string }[]>;
}

const KANBAN_SLOTS: { slot: RuleSlot; code: string; name: string }[] = [
  { slot: 'before_prompt', code: '01 · BEFORE_PROMPT', name: '发给模型前' },
  { slot: 'before_tool', code: '02 · BEFORE_TOOL', name: '调工具前' },
  { slot: 'after_tool', code: '03 · AFTER_TOOL', name: '调工具后' },
  { slot: 'on_stuck', code: '04 · ON_STUCK', name: '反复卡住时' },
  { slot: 'before_stop', code: '05 · BEFORE_STOP', name: '交付收尾前' },
];

function ruleActionBadge(kind: RuleActionKind): string {
  switch (kind) {
    case 'run':
      return '⚙ 执行';
    case 'ask':
      return '⏳ 确认';
    case 'skip':
      return '⊘ 跳过';
    case 'allow':
      return '✓ 放行';
    case 'pause':
      return '⏸ 暂停';
    default:
      return '💬 提醒';
  }
}

/**
 * Extracts a workspace-relative file path from a `files_and_tools.preview` summary line,
 * stripping optional leading tool verbs (`read`/`edit`/`write`) and supporting both `/` and `\`.
 */
export function extractContextFilePath(line: string): string | null {
  const cleaned = line.trim().replace(/^(?:read|edit|write)\s+/i, '');
  const token = cleaned.split(/\s+/)[0]?.replace(/^[`'"]+|[`'",:;()]+$/g, '') ?? '';
  if (!token || (!token.includes('/') && !token.includes('\\'))) {
    return null;
  }
  return token;
}

export function FullscreenLensBody({
  activeTab,
  session,
  entries,
  beat,
  context,
  rules,
  selectedTurnIndex,
  isRunning,
  pendingConfirm,
  playback,
  branchNodes,
  onSelectTurn,
  onRevealJsonl,
  onRevealPath,
  onForkCurrent,
  onForkFromEntry,
  onJumpToEntry,
  onSaveRule,
  allowedActionsBySlot,
}: FullscreenLensBodyProps) {
  const [selectedBucket, setSelectedBucket] = useState<BucketKey | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    () => branchNodes[branchNodes.length - 1]?.entry.id ?? '',
  );

  // Fullscreen Kanban rule creation drawer state
  const [creatingSlot, setCreatingSlot] = useState<RuleSlot | null>(null);
  const [ruleName, setRuleName] = useState('');
  const [ruleAction, setRuleAction] = useState<RuleActionKind>('run');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleArgvText, setRuleArgvText] = useState('cargo check --quiet');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const model = useMemo(
    () =>
      deriveKineticLoopModel({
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

  const cacheTrend = useMemo(
    () => deriveCrossTurnCacheTrend(entries, context, selectedTurnIndex),
    [entries, context, selectedTurnIndex],
  );

  const turnMap = useMemo(() => computeTurnNumbers(entries), [entries]);
  const turnEntries = useMemo(
    () =>
      entries.filter((e) => {
        const t = turnMap.get(e.id) ?? e.turn_index;
        return t === selectedTurnIndex;
      }),
    [entries, turnMap, selectedTurnIndex],
  );

  // Analyze notes positions: first notes entry before first assistant = Turn-1 frozen prefix; later = tail-appended
  const notesInsight = useMemo(() => {
    const latest = getLatestNotes(entries);
    const firstAssistantIdx = entries.findIndex((e) => e.type === 'assistant');
    const initialNotesEntry = entries.find(
      (e, idx) => e.type === 'notes' && (firstAssistantIdx < 0 || idx < firstAssistantIdx),
    );
    const initialSet = new Set(initialNotesEntry?.items ?? []);
    return latest.map((text) => ({
      text,
      placement: initialSet.has(text) ? ('prefix' as const) : ('tail' as const),
    }));
  }, [entries]);

  const { isPlaying, activeBeat, selectBeat } = playback;
  const activeNode = activeBeat ? model.nodes[activeBeat - 1] : null;

  // Resolve active inspector focus: playback beat takes live precedence; otherwise manual bucket or frozen beat
  const effectiveBucket: BucketKey = useMemo(() => {
    if (isPlaying && activeBeat) {
      if (activeBeat === 1) return 'rules_and_notes';
      if (activeBeat === 2) return 'conversation';
      if (activeBeat === 3) return model.hasTools ? 'files_and_tools' : 'conversation';
      return 'conversation';
    }
    if (selectedBucket) return selectedBucket;
    if (activeBeat === 1) return 'rules_and_notes';
    if (activeBeat === 2) return 'conversation';
    if (activeBeat === 3) return model.hasTools ? 'files_and_tools' : 'conversation';
    if (activeBeat === 4) return 'conversation';
    return model.hasTools ? 'files_and_tools' : 'rules_and_notes';
  }, [isPlaying, activeBeat, selectedBucket, model.hasTools]);

  const handleSelectStageBeat = (b: KineticBeatNum) => {
    setSelectedBucket(null);
    selectBeat(b);
  };

  const handleSelectBucket = (key: BucketKey) => {
    if (isPlaying) playback.stopPlayback();
    setSelectedBucket(key);
  };

  // Data for Right Live Inspector
  const assistantEntries = turnEntries.filter((e) => e.type === 'assistant');
  const latestThought = [...assistantEntries].reverse().find((e) => e.thought?.summary)?.thought;
  const turnChanges = turnEntries.flatMap((e) => e.changes ?? []);
  const turnToolResults = turnEntries.filter((e) => e.type === 'tool_result');
  const turnHooks = turnEntries.flatMap((e) => e.hook_applied ?? []);
  const filesBucket = context.buckets.find((b) => b.key === 'files_and_tools');
  const systemBucket = context.buckets.find((b) => b.key === 'system');
  const rulesBucket = context.buckets.find((b) => b.key === 'rules_and_notes');
  const convBucket = context.buckets.find((b) => b.key === 'conversation');

  const bucketTotal = Math.max(
    1,
    context.buckets.reduce((s, b) => s + Math.max(0, b.tokens), 0),
  );

  // Widescreen 5-segment tape calculation
  const tailPct = model.hasTailPin ? 3 : 0;
  const availPct = 100 - tailPct;
  const cachedTotalPct = context.totalTokens > 0 ? (model.cachePct / 100) * availPct : 0;
  const newSegPct = context.totalTokens > 0 ? Math.max(0, availPct - cachedTotalPct) : 0;
  const prefixShare = Math.min(cachedTotalPct, Math.max(cachedTotalPct > 0 ? 7 : 0, Math.round((((systemBucket?.tokens ?? 0) + (rulesBucket?.tokens ?? 0)) / bucketTotal) * cachedTotalPct)));
  const filesShare = Math.min(Math.max(0, cachedTotalPct - prefixShare), Math.round(((filesBucket?.tokens ?? 0) / bucketTotal) * cachedTotalPct));
  const historyShare = Math.max(0, cachedTotalPct - prefixShare - filesShare);

  const cachedTokensDisplay = Math.round(context.totalTokens * (model.cachePct / 100));

  // Open Kanban add rule form pre-bound to clicked slot
  const openKanbanCreate = (slot: RuleSlot) => {
    setCreatingSlot(slot);
    const firstAllowed = allowedActionsBySlot[slot][0].value;
    setRuleAction(firstAllowed);
    setRuleName('');
    setRuleDesc('');
    setRuleArgvText(slot === 'after_tool' ? 'cargo fmt --check' : 'cargo check --quiet');
    setRuleError(null);
  };

  const handleSubmitKanbanRule = (e: FormEvent) => {
    e.preventDefault();
    if (!creatingSlot) return;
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
    onSaveRule({
      id: `rule-${Date.now().toString(16).slice(-5)}`,
      name,
      slot: creatingSlot,
      scope: 'global',
      enabled: true,
      actionKind: ruleAction,
      description: ruleDesc.trim() || (argv ? `静态执行 ${argv.join(' ')}` : name),
      argv,
      timeoutSecs: ruleAction === 'run' ? 30 : undefined,
      maxTriggersPerRun: ruleAction === 'run' ? 2 : undefined,
    });
    setCreatingSlot(null);
    setRuleName('');
    setRuleDesc('');
    setRuleError(null);
  };

  /* ==================== TAB 1: 62% TELEMETRY CANVAS + 38% LIVE INSPECTOR ==================== */
  if (activeTab === 'context') {
    const inspectorHeading =
      effectiveBucket === 'files_and_tools'
        ? { title: '03 · 工具执行与文件上下文', sub: '展示本轮工具调用完整过程、PathFacts 安检、规则回执与落盘明细' }
        : effectiveBucket === 'rules_and_notes'
          ? { title: '02 · 规则与「让 AI 记住」缓存透视', sub: '冻结前缀与尾部锚定追加位置一览，零历史缓存击穿' }
          : effectiveBucket === 'system'
            ? { title: '01 · 固定系统前缀', sub: '第 1 轮冻结且永久命中 Prompt Cache 的基础指令与边界声明' }
            : { title: '04 · 思考摘要与对话因果链', sub: '展示本轮推理过程、往来对话记录与本地 JSONL v1 因果快照' };

    const recentJsonlEntries = (turnEntries.length > 0 ? turnEntries : entries).slice(-5);

    return (
      <div className="sv-fs-body flex-1 min-h-0" data-testid="fs-context-observatory">
        {/* LEFT 62% TELEMETRY CANVAS */}
        <section
          className="sv-scroll flex flex-col min-h-0 border-r"
          style={{ backgroundColor: 'var(--sv-stage)', borderColor: 'var(--sv-border)' }}
          aria-label="全景遥测画布"
        >
          {/* Zone A: Widescreen Sculptural Agent Loop Theater */}
          <div
            data-testid="loop-kinetic-stage"
            data-active-beat={activeBeat ?? 'settled'}
            className="px-7 py-5 border-b space-y-3.5"
            style={{ borderColor: 'var(--sv-border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="sv-mono text-[11px] uppercase tracking-[0.09em] inline-flex items-center gap-2"
                style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}
              >
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: 'var(--sv-amber)' }}
                  aria-hidden="true"
                />
                AGENT LOOP · 全景闭环舞台
              </span>
              <div className="flex flex-wrap items-center gap-3 text-xs sv-mono" style={{ color: 'var(--sv-ink-muted)' }}>
                <span>MODEL: {session.model}</span>
                <span aria-hidden="true">·</span>
                <span>按 ← / → 切轮次 · 点节点定格</span>
              </div>
            </div>

            {/* Widescreen Orbital Corridor (840 x 248, curves strictly inside x: 224..616) */}
            <div className="sv-fs-orbit-wrap">
              <svg
                viewBox="0 0 840 248"
                fill="none"
                preserveAspectRatio="xMidYMid meet"
                className="absolute inset-0 w-full h-full pointer-events-none"
                aria-hidden="true"
              >
                {/* Base closed-loop pill corridor */}
                <rect
                  x="224"
                  y="42"
                  width="392"
                  height="164"
                  rx="82"
                  stroke="var(--sv-loop-track)"
                  strokeWidth="1.6"
                />

                {/* Settled completed upper & lower rails */}
                {activeBeat === null && context.totalTokens > 0 && (
                  <>
                    <path d="M 224 42 H 616" stroke="var(--sv-ink)" strokeWidth="1.8" opacity="0.82" />
                    <path d="M 616 206 H 224" stroke="var(--sv-ink)" strokeWidth="1.6" opacity="0.65" />
                  </>
                )}

                {/* Beat 2..4 top flow 01 -> 02 */}
                {(activeBeat === 2 || activeBeat === 3 || activeBeat === 4) && (
                  <g key={`fs-top-${activeBeat === 2 ? 'live' : 'done'}`}>
                    <path
                      d="M 224 42 H 616"
                      pathLength={1}
                      stroke={activeBeat === 2 ? 'var(--sv-amber)' : 'var(--sv-ink)'}
                      strokeWidth={activeBeat === 2 ? '2.4' : '1.9'}
                      strokeLinecap="round"
                      className={activeBeat === 2 ? 'sv-svg-trace' : undefined}
                    />
                    <path
                      d="M 608 37 L 617 42 L 608 47"
                      stroke={activeBeat === 2 ? 'var(--sv-amber)' : 'var(--sv-ink)'}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {activeBeat === 2 && (
                      <>
                        <circle cx="0" cy="0" r="5" fill="var(--sv-amber)" className="sv-pulse-travel sv-pulse-travel-top" />
                        <circle cx="616" cy="42" r="5" fill="var(--sv-amber)" className="sv-pulse-static" />
                        <circle cx="616" cy="42" r="12" stroke="var(--sv-amber)" strokeWidth="1.2" className="sv-svg-ripple" />
                      </>
                    )}
                  </g>
                )}

                {/* Right vertical drop connector 02 -> 03 */}
                {(activeBeat === 3 || activeBeat === 4) && (
                  <path
                    key={`fs-drop-${activeBeat}`}
                    d="M 616 108 V 142"
                    pathLength={1}
                    stroke={activeBeat === 3 ? 'var(--sv-amber)' : 'var(--sv-ink)'}
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    className={activeBeat === 3 ? 'sv-svg-trace' : undefined}
                  />
                )}

                {/* Beat 3 with tools: Active Signal Vermilion Loop-Back Arc 03 -> 01 */}
                {model.hasTools && (activeBeat === 3 || (activeBeat === null && pendingConfirm)) && (
                  <g key="fs-b3-loop">
                    <path
                      d="M 616 196 H 316 C 254 196 242 152 242 124 C 242 94 254 64 286 54"
                      pathLength={1}
                      stroke="var(--sv-amber)"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      className="sv-svg-trace"
                    />
                    <path
                      d="M 277 50 L 288 53 L 281 62"
                      stroke="var(--sv-amber)"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle cx="0" cy="0" r="5.5" fill="var(--sv-amber)" className="sv-pulse-travel sv-pulse-travel-loop" />
                    <circle cx="242" cy="124" r="5.5" fill="var(--sv-amber)" className="sv-pulse-static" />
                    <circle
                      cx="242"
                      cy="124"
                      r="13"
                      stroke="var(--sv-amber)"
                      strokeWidth="1.3"
                      opacity="0.38"
                      className="sv-svg-ripple"
                    />
                  </g>
                )}

                {/* Settled subtle dashed loopback hint when tools ran */}
                {model.hasTools && activeBeat === null && !pendingConfirm && (
                  <g>
                    <path
                      d="M 616 194 H 316 C 254 194 242 152 242 124 C 242 94 254 66 286 56"
                      stroke="var(--sv-amber)"
                      strokeWidth="1.8"
                      strokeDasharray="5 4"
                      strokeLinecap="round"
                      opacity="0.85"
                    />
                    <circle cx="286" cy="56" r="3.5" fill="var(--sv-amber)" />
                  </g>
                )}

                {/* Pure chat direct chord skip when !hasTools */}
                {!model.hasTools && activeBeat === 3 && (
                  <g key="fs-b3-skip">
                    <path
                      d="M 616 42 C 580 120 420 182 224 206"
                      pathLength={1}
                      stroke="var(--sv-amber)"
                      strokeWidth="2.2"
                      strokeDasharray="5 4"
                      strokeLinecap="round"
                      className="sv-svg-trace"
                    />
                    <circle cx="224" cy="206" r="4.5" fill="var(--sv-amber)" />
                  </g>
                )}

                {/* Beat 4 completion settle into 04 REPLY */}
                {activeBeat === 4 && (
                  <g key="fs-b4-settle">
                    <path
                      d="M 616 206 H 224"
                      pathLength={1}
                      stroke="var(--sv-ink)"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      className="sv-svg-trace"
                    />
                    <circle cx="224" cy="206" r="5" fill="var(--sv-ink)" />
                  </g>
                )}
              </svg>

              {/* 4 Generous Quadrant Cards */}
              {model.nodes.map((node) => {
                const isActiveNode =
                  activeBeat === node.beat ||
                  (activeBeat === null && node.beat === 3 && (Boolean(pendingConfirm) || model.hasTools));
                const isDimmed =
                  activeBeat !== null
                    ? node.beat > activeBeat && !(activeBeat === 3 && node.beat === 1 && model.hasTools)
                    : Boolean(node.dimmed);
                const pos =
                  node.beat === 1
                    ? { insetInlineStart: 0, insetBlockStart: 0 }
                    : node.beat === 2
                      ? { insetInlineEnd: 0, insetBlockStart: 0 }
                      : node.beat === 3
                        ? { insetInlineEnd: 0, insetBlockEnd: 0 }
                        : { insetInlineStart: 0, insetBlockEnd: 0 };

                const chips: string[] =
                  node.beat === 1
                    ? [
                        model.cachePct > 0 ? `⚡ ${model.cachePct}% 缓存` : '首轮建缓存',
                        ...(model.hasTailPin ? ['📌 尾插'] : []),
                      ]
                    : node.beat === 2
                      ? [latestThought?.opaque ? latestThought.opaque.wire : '推理决策']
                      : node.beat === 3
                        ? model.hasTools
                          ? [
                              ...(turnChanges[0] ? [`edit ${turnChanges[0].path}`] : turnToolResults[0] ? [turnToolResults[0].tool_name ?? 'tool'] : []),
                              ...(turnHooks[0] ? [`⚙ ${turnHooks[0].summary.split(' ')[0]} (${turnHooks[0].exitCode ?? 0})`] : []),
                            ].slice(0, 2)
                          : ['直通跳过']
                        : [`${Math.max(1, turnEntries.length)} 条因果记录`];

                return (
                  <button
                    key={node.id}
                    type="button"
                    data-testid={`loop-node-${node.id}`}
                    data-active={isActiveNode ? 'true' : 'false'}
                    data-dimmed={isDimmed ? 'true' : 'false'}
                    aria-pressed={playback.frozenBeat === node.beat}
                    onClick={() => handleSelectStageBeat(node.beat)}
                    className="sv-fs-node"
                    style={pos}
                  >
                    <div
                      className="flex items-center justify-between gap-2 sv-mono text-[10.5px] tracking-[0.04em]"
                      style={{ color: isActiveNode ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)', fontWeight: isActiveNode ? 600 : 400 }}
                    >
                      <span>{node.code}</span>
                      <span className="sv-tabular">{node.metric}</span>
                    </div>
                    <div className="text-[13px] leading-snug" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                      {node.name}
                    </div>
                    <div className="text-[11.5px] leading-snug truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                      {node.caption}
                    </div>
                    {chips.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5 sv-mono">
                        {chips.map((c, idx) => (
                          <span
                            key={idx}
                            className="text-[10px] px-1.5 py-0.5 rounded-[2px] truncate max-w-[180px]"
                            style={
                              isActiveNode
                                ? { backgroundColor: 'var(--sv-amber-wash)', color: 'var(--sv-amber-ink)', fontWeight: 600 }
                                : { backgroundColor: 'var(--sv-hover)', color: 'var(--sv-ink-muted)' }
                            }
                          >
                            {c}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })}

              {/* Center Solid Telemetry Mask */}
              <div className="sv-fs-core" data-testid="kinetic-center-core">
                <div key={`core-${activeBeat ?? 'settled'}`} className="sv-core-swap">
                  <div
                    className="sv-mono sv-tabular text-[24px] leading-tight tracking-[-0.03em]"
                    style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
                  >
                    {activeNode ? activeNode.centerBig : model.settledCenterBig}
                  </div>
                  <div
                    className="sv-mono text-[11px] mt-0.5 tracking-[0.03em] whitespace-nowrap"
                    style={{
                      color: activeBeat === 3 || pendingConfirm ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)',
                      fontWeight: 600,
                    }}
                  >
                    {activeNode ? activeNode.centerSub : model.settledCenterSub}
                  </div>
                </div>
              </div>
            </div>

            {/* 4-Beat Interactive Scrubber Rail */}
            <div className="grid grid-cols-4 gap-2 sv-mono" data-testid="fs-scrubber">
              {model.nodes.map((node) => {
                const state =
                  activeBeat === node.beat
                    ? 'active'
                    : activeBeat !== null && node.beat < activeBeat
                      ? 'done'
                      : activeBeat === null && context.totalTokens > 0 && !node.dimmed
                        ? 'done'
                        : 'idle';
                return (
                  <button
                    key={node.id}
                    type="button"
                    data-testid={`fs-scrubber-${node.beat}`}
                    data-state={state}
                    onClick={() => handleSelectStageBeat(node.beat)}
                    className="sv-scrubber-step"
                  >
                    {state === 'active' && (
                      <span
                        key={`ruler-${node.beat}-${isPlaying ? 'play' : 'freeze'}`}
                        data-playing={isPlaying ? 'true' : 'false'}
                        className="sv-scrubber-ruler"
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate">
                      0{node.beat} {node.name}
                    </span>
                    <span className="sv-tabular shrink-0">
                      {state === 'active' && isPlaying ? '演示中' : node.metric}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Editorial Narration Bar */}
            <div
              key={`narr-${activeBeat ?? 'settled'}`}
              data-testid="kinetic-caption"
              className="px-3.5 py-2 text-[12.5px] leading-[1.5] flex items-center justify-between gap-3 sv-k-caption-enter"
              style={{
                borderInlineStart: `2.5px solid ${activeBeat || pendingConfirm ? 'var(--sv-amber)' : 'var(--sv-ink)'}`,
                backgroundColor: 'var(--sv-bg)',
                color: 'var(--sv-ink)',
              }}
            >
              <span>{activeNode ? activeNode.caption : model.settledCaption}</span>
              <span className="sv-mono text-[11px] shrink-0" style={{ color: 'var(--sv-ink-subtle)' }}>
                右侧实时检视 →
              </span>
            </div>
          </div>

          {/* Zone B: Widescreen Prompt Spectrum + Cross-Turn Cache Trend + 4-Column Ledger */}
          <div className="flex-1 px-7 py-5 space-y-4" style={{ backgroundColor: 'var(--sv-bg)' }}>
            {/* Top KPI + Cross-Turn Cache Hit Bar Chart */}
            <div className="flex flex-wrap items-end justify-between gap-5">
              <div className="flex flex-wrap items-end gap-7">
                <div className="leading-none">
                  <span
                    className="sv-mono sv-tabular text-[30px] tracking-[-0.03em]"
                    style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
                  >
                    {formatTokensCompact(context.totalTokens)}
                  </span>
                  <span className="sv-mono sv-tabular text-xs ml-1.5" style={{ color: 'var(--sv-ink-subtle)' }}>
                    / {formatTokensCompact(context.limitTokens)} ({model.usagePct}%)
                  </span>
                </div>

                <div className="flex flex-col gap-0.5" data-testid="lens-cache-chip">
                  <span className="sv-mono sv-tabular text-base leading-tight" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                    {context.totalTokens === 0
                      ? '待发送'
                      : model.cachePct > 0
                        ? `${model.cachePct}% · ${formatTokensCompact(cachedTokensDisplay)}`
                        : '首轮建缓存'}
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                    {model.cachePct > 0 ? 'KV Cache 命中免重算' : '下轮起复用系统前缀'}
                  </span>
                </div>

                <div className="flex flex-col gap-0.5">
                  <span
                    className="sv-mono sv-tabular text-base leading-tight"
                    style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}
                  >
                    {model.netDelta !== 0 ? formatTokenDelta(model.netDelta) : '+0'}
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                    本轮净增（尾插 0 击穿）
                  </span>
                </div>
              </div>

              {/* Cross-Turn Cache Hit Bar Chart */}
              <div className="flex flex-col items-end gap-1" data-testid="cross-turn-cache-trend">
                <div className="flex items-end gap-2 h-9 sv-mono">
                  {cacheTrend.map((pt) => (
                    <button
                      key={pt.turnIndex}
                      type="button"
                      onClick={() => onSelectTurn(pt.turnIndex)}
                      className="flex flex-col items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
                      title={`切换至第 ${pt.turnIndex} 轮`}
                    >
                      <span
                        className="block w-5 rounded-[1px]"
                        style={{
                          height: `${Math.max(4, Math.round((pt.cachePct / 100) * 24))}px`,
                          backgroundColor: pt.isCurrent ? 'var(--sv-ink)' : 'var(--sv-border-strong)',
                        }}
                      />
                      <span
                        className="text-[9.5px] sv-tabular"
                        style={{
                          color: pt.isCurrent ? 'var(--sv-ink)' : 'var(--sv-ink-subtle)',
                          fontWeight: pt.isCurrent ? 600 : 400,
                        }}
                      >
                        {pt.label} {pt.cachePct}%
                      </span>
                    </button>
                  ))}
                </div>
                <span className="text-[10.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                  跨轮缓存命中趋势
                </span>
              </div>
            </div>

            {/* 30px Widescreen Precision Hatched Tape with Staggered Beat 1 Snap */}
            <div className="space-y-1.5">
              <div
                data-testid="cache-tape-strip"
                data-beat={activeBeat ?? 'settled'}
                className="sv-wide-tape sv-mono"
                aria-label={`缓存命中 ${model.cachePct}%，本轮新算 ${model.newPct}%`}
              >
                {prefixShare > 0 && (
                  <div className="sv-wt-seg sv-wt-prefix" style={{ width: `${prefixShare}%` }}>
                    系统+规则
                  </div>
                )}
                {filesShare > 0 && (
                  <div
                    data-testid="tape-cached-seg"
                    className="sv-wt-seg sv-wt-hatch"
                    style={{ width: `${filesShare}%` }}
                  >
                    已读文件 {formatTokensCompact(filesBucket?.tokens ?? 0)}
                  </div>
                )}
                {historyShare > 0 && (
                  <div
                    data-testid={filesShare <= 0 ? 'tape-cached-seg' : undefined}
                    className="sv-wt-seg sv-wt-hatch"
                    style={{ width: `${historyShare}%` }}
                  >
                    历史对话（斜纹 = 复用缓存）
                  </div>
                )}
                {newSegPct > 0 && (
                  <div
                    data-testid="tape-new-seg"
                    className="sv-wt-seg sv-wt-new"
                    style={{ width: `${newSegPct}%` }}
                  >
                    本轮新算 {model.newPct}%
                  </div>
                )}
                {tailPct > 0 && (
                  <div data-testid="tape-tail-seg" className="sv-wt-seg sv-wt-tail" style={{ width: `${tailPct}%` }}>
                    📌
                  </div>
                )}
              </div>

              <div className="flex gap-1 text-[11px] sv-mono sv-tabular">
                <div
                  className="pt-1 flex items-center justify-between gap-2 truncate"
                  style={{
                    width: `${Math.max(20, Math.round(cachedTotalPct))}%`,
                    borderTop: '2px solid var(--sv-ink)',
                    color: 'var(--sv-ink)',
                    fontWeight: 600,
                  }}
                >
                  <span className="truncate">
                    {model.cachePct > 0 ? `← 前置冻结 + 已复用历史 (${model.cachePct}% CACHE HIT)` : '← 首轮建立冻结前缀'}
                  </span>
                  <span className="shrink-0">零字节改写</span>
                </div>
                <div
                  className="pt-1 flex items-center justify-between gap-2 flex-1"
                  style={{
                    borderTop: '2px solid var(--sv-amber)',
                    color: 'var(--sv-amber-ink)',
                    fontWeight: 600,
                  }}
                >
                  <span>本轮新算 ({model.newPct}%)</span>
                  <span>📌 尾插</span>
                </div>
              </div>
            </div>

            {/* 4-Column Clickable Context Bucket Strip */}
            <div
              className="grid grid-cols-2 lg:grid-cols-4 border-y"
              style={{ borderColor: 'var(--sv-border)' }}
              data-testid="fs-bucket-grid"
            >
              {(
                [
                  {
                    key: 'system',
                    code: '01 · 固定前缀',
                    name: '系统设定',
                    sub: '首轮冻结 · 永久缓存',
                    bucket: systemBucket,
                  },
                  {
                    key: 'rules_and_notes',
                    code: '02 · 尾插保缓存',
                    name: `规则与记住 (${model.notesAndRulesCount})`,
                    sub: `${notesInsight.length} 条记住 · ${rules.filter((r) => r.enabled).length} 条规则`,
                    bucket: rulesBucket,
                  },
                  {
                    key: 'files_and_tools',
                    code: '03 · 工具回流',
                    name: '文件与工具 ↺',
                    sub: `${filesBucket?.preview.length ?? 0} 项文件 · ${turnHooks.length} 次规则`,
                    bucket: filesBucket,
                  },
                  {
                    key: 'conversation',
                    code: '04 · 往来历史',
                    name: '对话与执行记录',
                    sub: `共 ${Math.max(1, entries.filter((e) => e.type === 'user').length)} 轮`,
                    bucket: convBucket,
                  },
                ] as const
              ).map((col) => {
                const tokens = col.bucket?.tokens ?? 0;
                const share = context.totalTokens > 0 ? Math.round((tokens / bucketTotal) * 100) : 0;
                const isSelected = effectiveBucket === col.key;
                return (
                  <button
                    key={col.key}
                    type="button"
                    data-testid={`fs-bucket-${col.key}`}
                    data-selected={isSelected ? 'true' : 'false'}
                    onClick={() => handleSelectBucket(col.key)}
                    className="sv-fs-bucket-col"
                  >
                    <div
                      className="flex items-center justify-between sv-mono text-[10.5px]"
                      style={{ color: isSelected ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)', fontWeight: isSelected ? 600 : 400 }}
                    >
                      <span>{col.code}</span>
                      <span className="sv-tabular">{share}%</span>
                    </div>
                    <div className="text-[13px]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                      {col.name}
                    </div>
                    <div
                      className="sv-mono sv-tabular text-lg leading-tight"
                      style={{ color: isSelected ? 'var(--sv-amber-ink)' : 'var(--sv-ink)', fontWeight: 600 }}
                    >
                      {formatTokensCompact(tokens)}
                    </div>
                    <div className="text-[11px] truncate" style={{ color: 'var(--sv-ink-subtle)' }}>
                      {col.sub}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* RIGHT 38% FULL-HEIGHT LIVE INSPECTOR */}
        <aside
          data-testid="fs-live-inspector"
          data-inspecting={effectiveBucket}
          aria-label="右侧实时内容检视器"
          className="flex flex-col min-h-0"
          style={{ backgroundColor: 'var(--sv-bg)' }}
        >
          <div className="px-6 py-4 border-b" style={{ borderColor: 'var(--sv-border)' }}>
            <div className="flex items-center gap-2">
              <h2 className="m-0 text-[15px]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                {inspectorHeading.title}
              </h2>
              <span className="sv-badge-amber sv-mono text-[10.5px] px-2 py-0.5 rounded-[2px]">
                {selectedBucket ? '定格检视' : '同步联动'}
              </span>
            </div>
            <p className="m-0 mt-1 text-xs" style={{ color: 'var(--sv-ink-muted)' }}>
              {inspectorHeading.sub}
            </p>
          </div>

          <div
            key={`ins-${effectiveBucket}-${selectedTurnIndex}`}
            className="sv-scroll flex-1 min-h-0 px-6 py-4 space-y-5 sv-inspector-enter"
          >
            {/* 1. Rules & 「让 AI 记住」 Cache Placement Perspective (featured on Beat 1 or rules_and_notes/system) */}
            {(effectiveBucket === 'rules_and_notes' || effectiveBucket === 'system') && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between sv-mono text-[10.5px] uppercase tracking-[0.07em]" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                  <span>让 AI 记住 ({notesInsight.length}) · 缓存位置透视</span>
                  <span style={{ color: 'var(--sv-amber-ink)' }}>0 缓存击穿</span>
                </div>
                <div
                  className="sv-card p-3 space-y-2 text-xs"
                  style={{ borderInlineStart: '2.5px solid var(--sv-amber)' }}
                >
                  {notesInsight.length === 0 ? (
                    <div style={{ color: 'var(--sv-ink-subtle)' }}>
                      当前会话暂无「让 AI 记住」要求。新增后将按修改时间点锚定追加在消息流尾部，零击穿历史缓存。
                    </div>
                  ) : (
                    notesInsight.map((item, i) => (
                      <div key={i} className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <Pin size={11} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)', flexShrink: 0 }} />
                          <span className="truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                            {item.text}
                          </span>
                        </span>
                        <span
                          className="sv-mono text-[11px] shrink-0"
                          style={{ color: item.placement === 'tail' ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)' }}
                        >
                          {item.placement === 'prefix' ? '第 1 轮冻结前缀' : '尾部锚定追加'}
                        </span>
                      </div>
                    ))
                  )}
                </div>

                {systemBucket && (
                  <div className="sv-card p-3 space-y-1 text-xs">
                    <div className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                      固定系统前缀 ({formatTokensCompact(systemBucket.tokens)})
                    </div>
                    <ul className="m-0 pl-4 space-y-0.5 text-[11.5px]" style={{ color: 'var(--sv-ink-muted)' }}>
                      {systemBucket.preview.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}

            {/* 2. Tool Execution Trace + Diff Preview + Deterministic Rule Receipts */}
            {effectiveBucket === 'files_and_tools' && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between sv-mono text-[10.5px] uppercase tracking-[0.07em]" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                  <span>本轮执行轨迹 ({model.toolActivityCount} 步)</span>
                  <span>PathFacts · 0 越界</span>
                </div>

                {turnChanges.length === 0 && turnToolResults.length === 0 && turnHooks.length === 0 ? (
                  <div className="sv-card p-3 text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
                    本轮未产生工具修改或规则执行记录。
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {turnChanges.filter((c) => c.source === 'starvessel').map((change, idx) => (
                      <div
                        key={change.path}
                        className="sv-card p-3 space-y-1.5 text-xs"
                        style={{ borderInlineStart: '2.5px solid var(--sv-amber)' }}
                      >
                        <div className="flex items-center justify-between gap-2 sv-mono">
                          <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                            {idx + 1}. edit · {change.path}
                          </span>
                          <span className="text-[11px] sv-tabular" style={{ color: 'var(--sv-ink-muted)' }}>
                            +{change.added} −{change.removed} · 已备份 .undo/
                          </span>
                        </div>
                        {change.diffPreview && (
                          <pre
                            className="m-0 p-2 rounded-[2px] text-[11px] overflow-x-auto leading-[1.5]"
                            style={{
                              backgroundColor: 'var(--sv-bg)',
                              border: '1px solid var(--sv-border)',
                              color: 'var(--sv-ink-muted)',
                            }}
                          >
                            {change.diffPreview.split('\n').slice(0, 6).join('\n')}
                          </pre>
                        )}
                      </div>
                    ))}

                    {turnToolResults.map((tr) => (
                      <div
                        key={tr.id}
                        className="sv-card p-3 space-y-1 text-xs"
                        style={{ borderInlineStart: '2.5px solid var(--sv-ink)' }}
                      >
                        <div className="flex items-center justify-between gap-2 sv-mono">
                          <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                            {tr.tool_name ?? 'tool_result'}
                          </span>
                          <span className="text-[11px] sv-tabular" style={{ color: 'var(--sv-ink-muted)' }}>
                            {tr.ok === false ? 'failed' : 'ok'}
                            {tr.duration_ms !== undefined ? ` · ${tr.duration_ms}ms` : ''}
                          </span>
                        </div>
                        {tr.summary && <div style={{ color: 'var(--sv-ink-muted)' }}>{tr.summary}</div>}
                      </div>
                    ))}

                    {turnHooks.map((hook) => (
                      <div
                        key={hook.ruleId}
                        className="sv-card p-3 space-y-1 text-xs"
                        style={{ borderInlineStart: '2.5px solid var(--sv-ink)' }}
                      >
                        <div className="flex items-center justify-between gap-2 sv-mono">
                          <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                            {hook.kind === 'run' ? '⚙' : '💬'} {hook.slot} · {hook.summary}
                          </span>
                          <span className="text-[11px] sv-tabular" style={{ color: 'var(--sv-ink-muted)' }}>
                            {hook.kind === 'run'
                              ? `exit ${hook.exitCode ?? 0}${hook.durationMs ? ` · ${(hook.durationMs / 1000).toFixed(1)}s` : ''}`
                              : 'hint'}
                          </span>
                        </div>
                        <div style={{ color: 'var(--sv-ink-muted)' }}>命中规则「{hook.ruleName}」</div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Loaded Files in Context Table */}
                {filesBucket && filesBucket.preview.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between sv-mono text-[10.5px] uppercase tracking-[0.07em]" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                      <span>当前在模型上下文里的文件 ({formatTokensCompact(filesBucket.tokens)})</span>
                      <span>点击定位</span>
                    </div>
                    <div className="border-t" style={{ borderColor: 'var(--sv-border)' }}>
                      {filesBucket.preview.map((line, i) => {
                        const fileCandidate = extractContextFilePath(line);
                        const canReveal = Boolean(session.workspace && fileCandidate);
                        return (
                          <div
                            key={i}
                            className="py-2 border-b flex items-center justify-between gap-3 text-xs"
                            style={{ borderColor: 'var(--sv-border)' }}
                          >
                            <span className="sv-mono truncate" style={{ color: 'var(--sv-ink)' }}>
                              {line}
                            </span>
                            {canReveal && fileCandidate && (
                              <button
                                type="button"
                                className="sv-btn sv-btn-ghost sv-mono text-[11px] px-1.5 min-h-[24px]"
                                onClick={() => onRevealPath(`${session.workspace}/${fileCandidate}`)}
                                title={`定位 ${fileCandidate}`}
                              >
                                ↗
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* 3. Reasoning ThoughtBlock Summary (featured on Beat 2/4 or conversation) */}
            {(effectiveBucket === 'conversation' || latestThought?.summary) && latestThought?.summary && (
              <section className="space-y-2">
                <div className="flex items-center justify-between sv-mono text-[10.5px] uppercase tracking-[0.07em]" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                  <span>02 · 本轮思考摘要</span>
                  <span>{latestThought.opaque?.wire ?? 'ThoughtBlock'}</span>
                </div>
                <div
                  className="sv-card p-3 text-xs leading-[1.6]"
                  style={{ borderInlineStart: '2.5px solid var(--sv-ink)', color: 'var(--sv-ink-muted)' }}
                >
                  {latestThought.summary}
                </div>
              </section>
            )}

            {/* 4. Local JSONL v1 Causal Chain Mini-Inspector (Always visible for transparency) */}
            <section className="space-y-2">
              <div className="flex items-center justify-between sv-mono text-[10.5px] uppercase tracking-[0.07em]" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                <span>本地 JSONL v1 因果链预览</span>
                <span>只追加 · 0 损坏</span>
              </div>
              <div className="sv-card p-3 sv-mono text-[11px] leading-[1.65] space-y-0.5">
                {recentJsonlEntries.length === 0 ? (
                  <div style={{ color: 'var(--sv-ink-subtle)' }}>等待首轮写入…</div>
                ) : (
                  recentJsonlEntries.map((e) => (
                    <div key={e.id} className="flex items-baseline gap-2 min-w-0">
                      <span className="shrink-0" style={{ color: 'var(--sv-ink-subtle)' }}>
                        {e.id.slice(0, 10)}
                      </span>
                      <span
                        className="w-[72px] shrink-0"
                        style={{
                          color: e.type === 'tool_result' ? 'var(--sv-amber-ink)' : 'var(--sv-ink)',
                          fontWeight: 600,
                        }}
                      >
                        {e.type}
                      </span>
                      <span className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                        {e.summary ?? e.text?.slice(0, 44) ?? e.branch_label ?? (e.items ? `notes(${e.items.length})` : 'entry')}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>

          <div
            className="h-11 shrink-0 px-6 border-t flex items-center justify-between gap-2 text-[11.5px] sv-mono"
            style={{ backgroundColor: 'var(--sv-stage)', borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
          >
            <span className="truncate" title={session.jsonlPath}>
              {session.jsonlPath}
            </span>
            <button
              type="button"
              className="inline-flex items-center gap-1 bg-transparent border-0 p-0 text-[11.5px] sv-mono cursor-pointer hover:underline underline-offset-2 shrink-0"
              style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
              onClick={onRevealJsonl}
            >
              <span>在 Finder 中显示</span>
              <ExternalLink size={11} aria-hidden="true" />
            </button>
          </div>
        </aside>
      </div>
    );
  }

  /* ==================== TAB 2: FULLSCREEN SPLIT BRANCH EXPLORER ==================== */
  if (activeTab === 'branches') {
    const selectedBranch =
      branchNodes.find((n) => n.entry.id === selectedBranchId) ??
      branchNodes[branchNodes.length - 1] ??
      null;
    const pairedReplies = selectedBranch
      ? entries.filter((e) => e.parent === selectedBranch.entry.id && e.type === 'assistant')
      : [];

    return (
      <div className="sv-fs-body flex-1 min-h-0" data-testid="fs-branches-split">
        <section
          className="sv-scroll p-7 border-r space-y-4"
          style={{ backgroundColor: 'var(--sv-stage)', borderColor: 'var(--sv-border)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="m-0 text-sm" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                O(1) 无损会话因果树（{branchNodes.length} 个节点）
              </h2>
              <p className="m-0 mt-0.5 text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
                点击任意分支节点在右侧预览上下文与分叉点，磁盘文件保持原样。
              </p>
            </div>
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

          <ol className="m-0 p-0 list-none space-y-1.5" aria-label="因果分叉树节点">
            {branchNodes.map(({ entry, turnNumber, depth, isForkChild }) => {
              const active = selectedBranch?.entry.id === entry.id;
              return (
                <li key={entry.id} style={{ paddingInlineStart: depth > 0 ? '20px' : '0px' }}>
                  <button
                    type="button"
                    onClick={() => setSelectedBranchId(entry.id)}
                    className="w-full text-left sv-card px-3.5 py-2.5 text-xs space-y-1 cursor-pointer transition-colors"
                    style={{
                      borderColor: active ? 'var(--sv-amber)' : 'var(--sv-border)',
                      backgroundColor: active ? 'var(--sv-amber-wash)' : 'var(--sv-card)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 sv-mono">
                      <span style={{ color: active ? 'var(--sv-amber-ink)' : 'var(--sv-ink)', fontWeight: 600 }}>
                        {isForkChild ? '⑂ ' : ''}
                        {turnNumber > 0 ? `TURN ${String(turnNumber).padStart(2, '0')} · ` : '分叉点 · '}
                        {entry.id}
                      </span>
                      {entry.branch_label && (
                        <span
                          className="text-[10.5px] px-1.5 py-0.5 rounded-[2px]"
                          style={{ backgroundColor: 'var(--sv-surface)', color: 'var(--sv-ink-muted)' }}
                        >
                          {entry.branch_label}
                        </span>
                      )}
                    </div>
                    <div className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                      {entry.text ?? entry.branch_label ?? '会话分叉节点'}
                    </div>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>

        <aside className="sv-scroll p-7 space-y-4" style={{ backgroundColor: 'var(--sv-bg)' }}>
          {selectedBranch ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--sv-border)' }}>
                <div className="space-y-0.5">
                  <div className="sv-mono text-xs" style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}>
                    {selectedBranch.turnNumber > 0
                      ? `TURN ${String(selectedBranch.turnNumber).padStart(2, '0')}`
                      : 'BRANCH NODE'}{' '}
                    · {selectedBranch.entry.id}
                  </div>
                  {selectedBranch.entry.parent && (
                    <div className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                      parent: {selectedBranch.entry.parent}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="sv-btn text-xs"
                    onClick={() => onForkFromEntry(selectedBranch.entry.id)}
                  >
                    <GitBranch size={12} aria-hidden="true" />
                    从此处分叉
                  </button>
                  <button
                    type="button"
                    className="sv-btn sv-btn-ink text-xs"
                    onClick={() => onJumpToEntry(selectedBranch.entry)}
                  >
                    跳转至对话流
                  </button>
                </div>
              </div>

              <div className="sv-card p-4 space-y-2">
                <div className="sv-mono text-[10.5px] uppercase" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                  节点指令
                </div>
                <p className="m-0 text-sm leading-[1.6]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                  {selectedBranch.entry.text ?? selectedBranch.entry.branch_label ?? '分叉起点'}
                </p>
              </div>

              {pairedReplies.map((rep) => (
                <div key={rep.id} className="sv-card p-4 space-y-2">
                  <div className="sv-mono text-[10.5px] uppercase" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
                    关联答复 · {rep.id}
                  </div>
                  <p className="m-0 text-xs leading-[1.65] whitespace-pre-wrap" style={{ color: 'var(--sv-ink-muted)' }}>
                    {rep.text?.slice(0, 420) ?? '（无正文输出）'}
                  </p>
                </div>
              ))}
            </>
          ) : (
            <div className="text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
              暂无分支节点。
            </div>
          )}
        </aside>
      </div>
    );
  }

  /* ==================== TAB 3: FULLSCREEN 5-SLOT HORIZONTAL RULE KANBAN ==================== */
  return (
    <div
      data-testid="fs-rules-kanban"
      className="flex-1 min-h-0 flex flex-col p-6 space-y-4 overflow-y-auto"
      style={{ backgroundColor: 'var(--sv-bg)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="m-0 text-sm" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
            规则轨道 · 5 槽横向看板
          </h2>
          <span
            className="sv-mono text-[11px] px-2 py-0.5 rounded-[2px]"
            style={{ backgroundColor: 'var(--sv-amber-wash)', color: 'var(--sv-amber-ink)', fontWeight: 600 }}
          >
            冻结 5 Slot × Action 契约
          </span>
        </div>
        <span className="text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
          项目级禁用 allow · 确定性 run 严限静态 argv（30s 超时 · 最多 2 次）
        </span>
      </div>

      {/* Inline pre-populated creation bar when user clicks `+ 新增规则` in any slot column */}
      {creatingSlot && (
        <form
          onSubmit={handleSubmitKanbanRule}
          data-testid="create-rule-form"
          className="sv-card p-4 space-y-3 text-xs"
          style={{ borderColor: 'var(--sv-amber)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="sv-mono" style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}>
              新增规则 → {KANBAN_SLOTS.find((s) => s.slot === creatingSlot)?.code}（
              {KANBAN_SLOTS.find((s) => s.slot === creatingSlot)?.name}）
            </span>
            <button
              type="button"
              className="sv-btn sv-btn-ghost sv-btn-icon"
              aria-label="取消新增规则"
              onClick={() => setCreatingSlot(null)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label htmlFor="sv-kb-name" className="block text-[11px]" style={{ fontWeight: 600 }}>
                规则名称
              </label>
              <input
                id="sv-kb-name"
                data-testid="rule-name-input"
                type="text"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="例如：交付前运行 cargo clippy"
                className="w-full h-8 px-2.5 rounded-[3px] text-xs"
                style={{
                  backgroundColor: 'var(--sv-bg)',
                  border: '1px solid var(--sv-border-strong)',
                  color: 'var(--sv-ink)',
                }}
                autoFocus
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="sv-kb-action" className="block text-[11px]" style={{ fontWeight: 600 }}>
                合法动作
              </label>
              <select
                id="sv-kb-action"
                data-testid="rule-action-select"
                value={ruleAction}
                onChange={(e) => setRuleAction(e.target.value as RuleActionKind)}
                className="w-full h-8 px-2 rounded-[3px] text-xs"
                style={{
                  backgroundColor: 'var(--sv-bg)',
                  border: '1px solid var(--sv-border-strong)',
                  color: 'var(--sv-ink)',
                }}
              >
                {allowedActionsBySlot[creatingSlot].map((act) => (
                  <option key={act.value} value={act.value}>
                    {act.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="sv-kb-payload" className="block text-[11px]" style={{ fontWeight: 600 }}>
                {ruleAction === 'run' ? '静态 argv（空格分词，零 Shell 拼接）' : '提醒内容 / 说明'}
              </label>
              <input
                id="sv-kb-payload"
                data-testid={ruleAction === 'run' ? 'rule-argv-input' : 'rule-desc-input'}
                type="text"
                value={ruleAction === 'run' ? ruleArgvText : ruleDesc}
                onChange={(e) =>
                  ruleAction === 'run' ? setRuleArgvText(e.target.value) : setRuleDesc(e.target.value)
                }
                placeholder={ruleAction === 'run' ? 'cargo check --quiet' : '一句白话约定…'}
                className={`w-full h-8 px-2.5 rounded-[3px] text-xs ${ruleAction === 'run' ? 'sv-mono' : ''}`}
                style={{
                  backgroundColor: 'var(--sv-bg)',
                  border: '1px solid var(--sv-border-strong)',
                  color: 'var(--sv-ink)',
                }}
              />
            </div>
          </div>

          {ruleError && (
            <p className="m-0 text-xs" role="alert" style={{ color: 'var(--sv-danger)' }}>
              {ruleError}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button type="button" className="sv-btn text-xs" onClick={() => setCreatingSlot(null)}>
              取消
            </button>
            <button type="submit" data-testid="save-rule-submit" className="sv-btn sv-btn-amber text-xs">
              保存为明文规则
            </button>
          </div>
        </form>
      )}

      {/* 5 Horizontal Architectural Slot Columns */}
      <div className="sv-kanban-5 flex-1">
        {KANBAN_SLOTS.map(({ slot, code, name }) => {
          const slotRules = rules.filter((r) => r.slot === slot);
          return (
            <section
              key={slot}
              data-testid={`kanban-slot-${slot}`}
              className="sv-kanban-col"
              aria-label={`${code} ${name}`}
            >
              <div className="space-y-3 min-h-0 flex-1 flex flex-col">
                <div className="space-y-0.5">
                  <div className="sv-mono text-[10px] tracking-[0.06em]" style={{ color: 'var(--sv-ink-subtle)' }}>
                    {code}
                  </div>
                  <div className="text-[13px]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                    {name}
                  </div>
                </div>

                <div className="space-y-2 flex-1">
                  {slotRules.length === 0 ? (
                    <div className="text-[11.5px] py-2" style={{ color: 'var(--sv-ink-subtle)' }}>
                      暂无挂载规则
                    </div>
                  ) : (
                    slotRules.map((rule) => {
                      const isRun = rule.actionKind === 'run';
                      return (
                        <div
                          key={rule.id}
                          className="sv-card p-2.5 space-y-1.5 text-xs"
                          style={{
                            borderInlineStart: `2px solid ${isRun ? 'var(--sv-amber)' : 'var(--sv-ink)'}`,
                            opacity: rule.enabled ? 1 : 0.55,
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="leading-snug" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                              {rule.name}
                            </span>
                            <span
                              className="sv-mono text-[10px] px-1.5 py-0.5 rounded-[2px] shrink-0"
                              style={
                                isRun
                                  ? { backgroundColor: 'var(--sv-amber-wash)', color: 'var(--sv-amber-ink)', fontWeight: 600 }
                                  : { backgroundColor: 'var(--sv-hover)', color: 'var(--sv-ink-muted)' }
                              }
                            >
                              {ruleActionBadge(rule.actionKind)}
                            </span>
                          </div>

                          <div
                            className={`text-[11px] leading-snug break-words ${rule.argv ? 'sv-mono' : ''}`}
                            style={{ color: 'var(--sv-ink-muted)' }}
                          >
                            {rule.argv ? JSON.stringify(rule.argv) : rule.description}
                          </div>

                          <div className="flex items-center justify-between pt-0.5 text-[10.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                            <span>{rule.scope === 'global' ? '全局' : '项目 · 哈希确认'}</span>
                            <label className="inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={rule.enabled}
                                onChange={() => onSaveRule({ ...rule, enabled: !rule.enabled })}
                              />
                              <span>{rule.enabled ? '启用' : '停用'}</span>
                            </label>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <button
                type="button"
                data-testid={`kanban-add-rule-${slot}`}
                onClick={() => openKanbanCreate(slot)}
                className="w-full py-1.5 px-2 rounded-[2px] text-[11.5px] cursor-pointer bg-transparent transition-colors hover:bg-[var(--sv-hover)] inline-flex items-center justify-center gap-1"
                style={{
                  border: '1px dashed var(--sv-border-strong)',
                  color: 'var(--sv-ink-muted)',
                }}
              >
                <Plus size={12} aria-hidden="true" />
                新增规则
              </button>
            </section>
          );
        })}
      </div>
    </div>
  );
}
