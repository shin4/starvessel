import { useMemo, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowUpRight, GitBranch, HelpCircle, Pin, Plus, X } from 'lucide-react';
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
import { RememberPrinciplePopover, useRememberTipController } from './RememberPrinciplePopover';
import { handleTabListKeyDown } from './tablist-keys';

export type BucketKey = 'system' | 'rules_and_notes' | 'files_and_tools' | 'conversation';
export type InspectorView = 'exec' | 'files' | 'notes' | 'jsonl';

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
  onUpdateNotes?: (notes: string[]) => void;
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

const SLOT_SHORT: Record<RuleSlot, string> = {
  before_prompt: '01',
  before_tool: '02',
  after_tool: '03',
  on_stuck: '04',
  before_stop: '05',
};

const PIP_LABEL: Record<KineticBeatNum, string> = {
  1: '装填上下文',
  2: '模型思考',
  3: '工具与规则',
  4: '输出答复',
};

const BUCKET_VIEW: Record<BucketKey, InspectorView> = {
  system: 'notes',
  rules_and_notes: 'notes',
  files_and_tools: 'files',
  conversation: 'jsonl',
};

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
/** Unified-diff content lines only: keeps +/- body lines, drops `+++`/`---` file headers. */
export function diffContentLines(diff: string): string[] {
  return diff
    .split('\n')
    .filter((l) => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---'));
}

export function extractContextFilePath(line: string): string | null {
  const cleaned = line.trim().replace(/^(?:read|edit|write)\s+/i, '');
  const token = cleaned.split(/\s+/)[0]?.replace(/^[`'"]+|[`'",:;()]+$/g, '') ?? '';
  if (!token || (!token.includes('/') && !token.includes('\\'))) {
    return null;
  }
  return token;
}

/** Splits the remainder of a context file line into a quiet meta caption and an optional token size. */
export function parseContextFileMeta(line: string, path: string): { meta: string; size: string | null } {
  const idx = line.indexOf(path);
  const rest = (idx >= 0 ? line.slice(idx + path.length) : '')
    .trim()
    .replace(/^\(/, '')
    .replace(/\)$/, '');
  const sizeMatch = /[+\-−]?\d+(?:\.\d+)?k\b/.exec(rest);
  const size = sizeMatch ? sizeMatch[0] : null;
  const meta = (size ? rest.replace(size, '') : rest)
    .replace(/\s*·\s*·\s*/g, ' · ')
    .replace(/^\s*·\s*/, '')
    .replace(/\s*·\s*$/, '')
    .trim();
  return { meta, size };
}

function formatElapsedSecs(secs: number): string | null {
  // Hide implausible spans (e.g. fixture history mixed with live wall-clock entries)
  if (!Number.isFinite(secs) || secs <= 0 || secs > 6 * 3600) return null;
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m${String(s).padStart(2, '0')}s`;
}

function basename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

function shortHookLabel(summary: string): string {
  const words = summary.trim().split(/\s+/);
  if (words.length > 1 && !words[1].startsWith('-')) return words[1];
  return words[0] ?? summary;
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
  onUpdateNotes,
  onForkCurrent,
  onForkFromEntry,
  onJumpToEntry,
  onSaveRule,
  allowedActionsBySlot,
}: FullscreenLensBodyProps) {
  const [selectedBucket, setSelectedBucket] = useState<BucketKey | null>(null);
  const [manualView, setManualView] = useState<InspectorView | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    () => branchNodes[branchNodes.length - 1]?.entry.id ?? '',
  );

  // Fullscreen Kanban rule creation state
  const [creatingSlot, setCreatingSlot] = useState<RuleSlot | null>(null);
  const [ruleName, setRuleName] = useState('');
  const [ruleAction, setRuleAction] = useState<RuleActionKind>('run');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleArgvText, setRuleArgvText] = useState('cargo check --quiet');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const tapeTip = useRememberTipController({ openOnClick: true });
  const notesTip = useRememberTipController({ openOnClick: true });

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

  // 「让 AI 记住」 placement: notes present before the first assistant reply are frozen into the Turn-1 prefix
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

  // ---------- Turn facts ----------
  const userEntry = turnEntries.find((e) => e.type === 'user');
  const assistantEntries = turnEntries.filter((e) => e.type === 'assistant');
  const firstAssistant = assistantEntries[0];
  const latestThought = [...assistantEntries].reverse().find((e) => e.thought?.summary)?.thought;
  const turnChanges = turnEntries.flatMap((e) => e.changes ?? []);
  const svEdited = turnChanges.filter((c) => c.source === 'starvessel');
  const turnToolResults = turnEntries.filter((e) => e.type === 'tool_result');
  const turnHooks = turnEntries.flatMap((e) => e.hook_applied ?? []);
  const filesBucket = context.buckets.find((b) => b.key === 'files_and_tools');
  const systemBucket = context.buckets.find((b) => b.key === 'system');
  const rulesBucket = context.buckets.find((b) => b.key === 'rules_and_notes');
  const convBucket = context.buckets.find((b) => b.key === 'conversation');
  const enabledRules = rules.filter((r) => r.enabled);

  const turnTs = turnEntries.map((e) => e.ts).filter((t) => t > 0);
  const turnElapsed = turnTs.length > 1 ? formatElapsedSecs(Math.max(...turnTs) - Math.min(...turnTs)) : null;
  const thinkElapsed =
    userEntry && firstAssistant ? formatElapsedSecs(firstAssistant.ts - userEntry.ts) : null;

  const contextFiles = useMemo(
    () =>
      (filesBucket?.preview ?? [])
        .map((line) => {
          const path = extractContextFilePath(line);
          if (!path) return null;
          return { line, path, ...parseContextFileMeta(line, path) };
        })
        .filter((f): f is { line: string; path: string; meta: string; size: string | null } => f !== null),
    [filesBucket],
  );

  const execCount = svEdited.length + turnToolResults.length + turnHooks.length + (pendingConfirm ? 1 : 0);

  // Tool chain summary for 03 tag + center sculpture
  const toolTags = useMemo(() => {
    const tags: string[] = [];
    if (svEdited.length > 0) tags.push('edit');
    for (const tr of turnToolResults) tags.push(tr.tool_name ?? 'tool');
    for (const h of turnHooks) tags.push(h.kind === 'run' ? shortHookLabel(h.summary) : 'hint');
    return Array.from(new Set(tags)).slice(0, 3);
  }, [svEdited.length, turnToolResults, turnHooks]);

  const toolChain = useMemo(() => {
    const chain: string[] = [];
    if (svEdited[0]) chain.push(`edit ${basename(svEdited[0].path)}`);
    else if (turnToolResults[0]) chain.push(turnToolResults[0].tool_name ?? 'tool');
    const runHook = turnHooks.find((h) => h.kind === 'run');
    if (runHook) {
      chain.push(`${runHook.summary.split(/\s+/).slice(0, 2).join(' ')} ${(runHook.exitCode ?? 0) === 0 ? '✓' : '✗'}`);
    } else if (turnHooks[0]) {
      chain.push('规则提醒');
    }
    return chain.join(' → ');
  }, [svEdited, turnToolResults, turnHooks]);

  // ---------- Left → Right sync ----------
  const beatBucket = (b: KineticBeatNum): BucketKey =>
    b === 1 ? 'system' : b === 3 && model.hasTools ? 'files_and_tools' : 'conversation';
  const beatView = (b: KineticBeatNum): InspectorView =>
    b === 1 ? 'notes' : b === 3 ? (model.hasTools || pendingConfirm ? 'exec' : 'jsonl') : 'jsonl';

  const highlightedBucket: BucketKey | null =
    isPlaying && activeBeat
      ? beatBucket(activeBeat)
      : selectedBucket ?? (activeBeat ? beatBucket(activeBeat) : model.hasTools ? 'files_and_tools' : null);

  const autoView: InspectorView =
    isPlaying && activeBeat
      ? beatView(activeBeat)
      : selectedBucket
        ? BUCKET_VIEW[selectedBucket]
        : activeBeat
          ? beatView(activeBeat)
          : model.hasTools || pendingConfirm
            ? 'exec'
            : 'jsonl';
  const view: InspectorView = isPlaying ? autoView : manualView ?? autoView;
  const synced = isPlaying || manualView === null;

  const handleSelectStageBeat = (b: KineticBeatNum) => {
    setSelectedBucket(null);
    setManualView(null);
    selectBeat(b);
  };

  const handleSelectBucket = (key: BucketKey) => {
    if (isPlaying) playback.stopPlayback();
    setSelectedBucket(key);
    setManualView(null);
  };

  // ---------- Tape ----------
  const bucketTotal = Math.max(
    1,
    context.buckets.reduce((s, b) => s + Math.max(0, b.tokens), 0),
  );
  const tailPct = model.hasTailPin ? 2 : 0;
  const availPct = 100 - tailPct;
  const cachedPct = context.totalTokens > 0 ? (model.cachePct / 100) * availPct : 0;
  const newPct = context.totalTokens > 0 ? Math.max(0, availPct - cachedPct) : 0;
  const prefixPct = Math.min(
    cachedPct,
    Math.max(
      cachedPct > 0 ? 4 : 0,
      Math.round((((systemBucket?.tokens ?? 0) + (rulesBucket?.tokens ?? 0)) / bucketTotal) * 100),
    ),
  );
  const hatchPct = Math.max(0, cachedPct - prefixPct);

  // ---------- Notes editing ----------
  const latestNoteTexts = notesInsight.map((n) => n.text);
  const handleAddNote = () => {
    const trimmed = noteDraft.trim();
    if (!trimmed || !onUpdateNotes) return;
    onUpdateNotes([...latestNoteTexts, trimmed]);
    setNoteDraft('');
  };
  const handleNoteKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
      handleAddNote();
    }
  };

  // ---------- Kanban ----------
  const openKanbanCreate = (slot: RuleSlot) => {
    setCreatingSlot(slot);
    setRuleAction(allowedActionsBySlot[slot][0].value);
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

  /* ==================== TAB 1: 64% VISUAL STAGE | 36% FOCUSED INSPECTOR ==================== */
  if (activeTab === 'context') {
    // Quadrant node facts (2-line metric cards)
    const nodeFacts: Record<
      KineticBeatNum,
      { label: string; value: string; tag: string; side: 'left' | 'right' }
    > = {
      1: {
        label: '上下文',
        value: formatTokensCompact(context.totalTokens),
        tag: context.totalTokens === 0 ? '待发送' : model.cachePct > 0 ? `${model.cachePct}% 缓存` : '首轮建缓存',
        side: 'left',
      },
      2: {
        label: '思考',
        value: isRunning && beat.stage === 'reason' ? '…' : thinkElapsed ?? (latestThought ? '✓' : '–'),
        tag: latestThought?.summary ? `${latestThought.summary.length} 字摘要` : '直接答复',
        side: 'right',
      },
      3: {
        label: '工具 ↺',
        value: pendingConfirm ? '待确认' : model.hasTools ? `${model.toolActivityCount} 步` : '直通',
        tag: pendingConfirm ? pendingConfirm.toolName : toolTags.length > 0 ? toolTags.join(' · ') : '未调用',
        side: 'right',
      },
      4: {
        label: '答复',
        value: model.netDelta !== 0 ? formatTokenDelta(model.netDelta) : '–',
        tag: pendingConfirm ? '待收口' : isRunning ? '输出中' : firstAssistant?.text ? '落盘' : '–',
        side: 'left',
      },
    };

    // Center sculpture: 2–4 char headline + 1 concise mono line
    const coreFor = (b: KineticBeatNum | null): { big: string; sub: string; hot: boolean } => {
      if (b === 1) {
        return {
          big: formatTokensCompact(context.totalTokens),
          sub: model.cachePct > 0 ? `${model.cachePct}% 缓存复用 · 0 击穿` : '首轮建立冻结前缀',
          hot: false,
        };
      }
      if (b === 2) {
        const excerpt = latestThought?.summary
          ? latestThought.summary.length > 26
            ? `${latestThought.summary.slice(0, 26)}…`
            : latestThought.summary
          : '推理与规划';
        return { big: '思考', sub: excerpt, hot: false };
      }
      if (b === 3) {
        if (pendingConfirm) return { big: '待确认', sub: pendingConfirm.commandOrPath, hot: true };
        return model.hasTools
          ? { big: '↺ 工具回流', sub: toolChain || `${model.toolActivityCount} 步`, hot: true }
          : { big: '直通', sub: '纯对话 · 跳过工具', hot: false };
      }
      if (b === 4) {
        return {
          big: model.netDelta !== 0 ? formatTokenDelta(model.netDelta) : '落盘',
          sub: '写入 .jsonl',
          hot: false,
        };
      }
      // Settled overview
      if (pendingConfirm) return { big: '待确认', sub: pendingConfirm.commandOrPath, hot: true };
      if (model.hasTools) return { big: '↺ 工具回流', sub: toolChain || `${model.toolActivityCount} 步`, hot: true };
      if (context.totalTokens > 0) {
        return model.cachePct > 0
          ? { big: `${model.cachePct}%`, sub: 'CACHE HIT', hot: false }
          : { big: formatTokensCompact(context.totalTokens), sub: '首轮建缓存', hot: false };
      }
      return { big: 'READY', sub: '等待首轮', hot: false };
    };
    const core = coreFor(activeBeat);

    const views: { id: InspectorView; label: string; count: number | null }[] = [
      { id: 'exec', label: '执行', count: execCount },
      { id: 'files', label: '文件', count: contextFiles.length },
      { id: 'notes', label: '记住', count: notesInsight.length },
      { id: 'jsonl', label: 'JSONL', count: null },
    ];

    const jsonlTail = (turnEntries.length > 0 ? turnEntries : entries).slice(-8);

    return (
      <div className="sv-fs-body flex-1 min-h-0" data-testid="fs-context-observatory">
        {/* LEFT 64% VISUAL STAGE */}
        <section
          className="sv-fs-stage border-r"
          style={{ backgroundColor: 'var(--sv-stage)', borderColor: 'var(--sv-border)' }}
          aria-label="闭环与上下文舞台"
        >
          {/* Upper: Airy Sculptural Closed-Loop Canvas */}
          <div
            data-testid="loop-kinetic-stage"
            data-active-beat={activeBeat ?? 'settled'}
            className="px-11 pt-8 pb-6 border-b flex flex-col justify-between gap-6"
            style={{ borderColor: 'var(--sv-border)' }}
          >
            <div className="flex items-center justify-between">
              <span
                className="sv-mono text-[11px] uppercase tracking-[0.1em] inline-flex items-center gap-2"
                style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}
              >
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: 'var(--sv-amber)' }}
                  aria-hidden="true"
                />
                AGENT LOOP
              </span>
              {turnElapsed && (
                <span className="sv-mono sv-tabular text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
                  {turnElapsed}
                </span>
              )}
            </div>

            <div className="sv-orbit">
              <svg
                viewBox="0 0 832 316"
                fill="none"
                preserveAspectRatio="xMidYMid meet"
                className="absolute inset-0 w-full h-full pointer-events-none"
                aria-hidden="true"
              >
                {/* Flush stadium corridor */}
                <rect x="196" y="54" width="440" height="208" rx="104" stroke="var(--sv-loop-track)" strokeWidth="1.6" />

                {/* 01 → 02 top flow */}
                {(activeBeat === null ? context.totalTokens > 0 : activeBeat >= 2) && (
                  <g key={`top-${activeBeat === 2 ? 'live' : 'done'}`}>
                    <path
                      d="M 184 54 H 644"
                      pathLength={1}
                      stroke={activeBeat === 2 ? 'var(--sv-amber)' : 'var(--sv-ink)'}
                      strokeWidth={activeBeat === 2 ? '2.4' : '2'}
                      strokeLinecap="round"
                      className={activeBeat === 2 ? 'sv-svg-trace' : undefined}
                    />
                    <path
                      d="M 636 49 L 646 54 L 636 59"
                      stroke={activeBeat === 2 ? 'var(--sv-amber)' : 'var(--sv-ink)'}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </g>
                )}

                {/* Beat 1: single precision ripple leaving 01 */}
                {activeBeat === 1 && (
                  <g key="b1">
                    <circle cx="184" cy="54" r="4.5" fill="var(--sv-amber)" />
                    <circle cx="184" cy="54" r="12" stroke="var(--sv-amber)" strokeWidth="1.2" className="sv-svg-ripple" />
                  </g>
                )}

                {/* Beat 2: traveling pulse along 01 → 02 */}
                {activeBeat === 2 && (
                  <g key="b2">
                    <circle cx="0" cy="0" r="5" fill="var(--sv-amber)" className="sv-pulse-travel sv-pulse-travel-top" />
                    <circle cx="644" cy="54" r="5" fill="var(--sv-amber)" className="sv-pulse-static" />
                    <circle cx="644" cy="54" r="13" stroke="var(--sv-amber)" strokeWidth="1.2" className="sv-svg-ripple" />
                  </g>
                )}

                {/* 02 → 03 right-side downward connector */}
                {(activeBeat === null ? context.totalTokens > 0 : activeBeat >= 3) && (
                  <g key={`drop-${activeBeat === 3 ? 'live' : 'done'}`}>
                    <path
                      d="M 744 106 V 206"
                      pathLength={1}
                      stroke={activeBeat === 3 ? 'var(--sv-amber)' : 'var(--sv-ink)'}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      className={activeBeat === 3 ? 'sv-svg-trace' : undefined}
                    />
                    <path
                      d="M 739 199 L 744 208 L 749 199"
                      stroke={activeBeat === 3 ? 'var(--sv-amber)' : 'var(--sv-ink)'}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </g>
                )}

                {/* 03 ↺ 01 flush vermilion return loop (live on Beat 3, dashed hint when settled) */}
                {model.hasTools && (activeBeat === 3 || (activeBeat === null && pendingConfirm)) && (
                  <g key="b3-loop">
                    <path
                      d="M 646 262 H 300 A 104 104 0 0 1 300 54"
                      pathLength={1}
                      stroke="var(--sv-amber)"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      className="sv-svg-trace"
                    />
                    <path
                      d="M 291 49 L 302 54 L 291 59"
                      stroke="var(--sv-amber)"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle cx="0" cy="0" r="6" fill="var(--sv-amber)" className="sv-pulse-travel sv-pulse-travel-loop" />
                    <circle cx="196" cy="158" r="6" fill="var(--sv-amber)" className="sv-pulse-static" />
                    <circle cx="196" cy="158" r="16" stroke="var(--sv-amber)" strokeWidth="1.2" opacity="0.32" />
                    <circle cx="196" cy="158" r="16" stroke="var(--sv-amber)" strokeWidth="1.2" opacity="0.34" className="sv-svg-ripple" />
                  </g>
                )}

                {model.hasTools && activeBeat === null && !pendingConfirm && (
                  <g>
                    <path
                      d="M 646 262 H 300 A 104 104 0 0 1 300 54"
                      stroke="var(--sv-amber)"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 291 49 L 302 54 L 291 59"
                      stroke="var(--sv-amber)"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle cx="196" cy="158" r="5" fill="var(--sv-amber)" />
                    <circle cx="196" cy="158" r="14" stroke="var(--sv-amber)" strokeWidth="1.1" opacity="0.3" />
                  </g>
                )}

                {/* Pure chat: crisp direct bypass 03 → 04 */}
                {!model.hasTools && activeBeat === 3 && (
                  <g key="b3-skip">
                    <path
                      d="M 646 262 H 184"
                      pathLength={1}
                      stroke="var(--sv-amber)"
                      strokeWidth="2.2"
                      strokeDasharray="5 4"
                      strokeLinecap="round"
                      className="sv-svg-trace"
                    />
                    <circle cx="184" cy="262" r="4.5" fill="var(--sv-amber)" />
                  </g>
                )}

                {/* 03 → 04 completion stroke */}
                {(activeBeat === 4 || (activeBeat === null && !model.hasTools && context.totalTokens > 0)) && (
                  <g key={`b4-${activeBeat === 4 ? 'live' : 'done'}`}>
                    <path
                      d="M 646 262 H 184"
                      pathLength={1}
                      stroke="var(--sv-ink)"
                      strokeWidth="2"
                      strokeLinecap="round"
                      className={activeBeat === 4 ? 'sv-svg-trace' : undefined}
                    />
                    <path
                      d="M 192 257 L 182 262 L 192 267"
                      stroke="var(--sv-ink)"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </g>
                )}
              </svg>

              {/* 4 minimal quadrant nodes */}
              {model.nodes.map((node) => {
                const facts = nodeFacts[node.beat];
                const isActiveNode =
                  activeBeat === node.beat ||
                  (activeBeat === null && node.beat === 3 && (Boolean(pendingConfirm) || model.hasTools));
                const isDimmed =
                  activeBeat !== null
                    ? node.beat > activeBeat && !(activeBeat === 3 && node.beat === 1 && model.hasTools)
                    : Boolean(node.dimmed);
                const pos =
                  node.beat === 1
                    ? { insetInlineStart: 0, insetBlockStart: '2.5%' }
                    : node.beat === 2
                      ? { insetInlineEnd: 0, insetBlockStart: '2.5%' }
                      : node.beat === 3
                        ? { insetInlineEnd: 0, insetBlockEnd: '2.5%' }
                        : { insetInlineStart: 0, insetBlockEnd: '2.5%' };
                const num = `0${node.beat}`;
                const accent = isActiveNode ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)';

                return (
                  <button
                    key={node.id}
                    type="button"
                    data-testid={`loop-node-${node.id}`}
                    data-active={isActiveNode ? 'true' : 'false'}
                    data-dimmed={isDimmed ? 'true' : 'false'}
                    data-side={facts.side}
                    aria-pressed={playback.frozenBeat === node.beat}
                    aria-label={`${num} ${PIP_LABEL[node.beat]} · ${facts.value}`}
                    onClick={() => handleSelectStageBeat(node.beat)}
                    className="sv-orbit-node"
                    style={pos}
                  >
                    <span
                      className="flex items-center justify-between gap-2 sv-mono text-[11px]"
                      style={{ color: accent, fontWeight: isActiveNode ? 600 : 400 }}
                    >
                      {facts.side === 'left' ? (
                        <>
                          <span>{num}</span>
                          <span>{facts.label}</span>
                        </>
                      ) : (
                        <>
                          <span>{facts.label}</span>
                          <span>{num}</span>
                        </>
                      )}
                    </span>
                    <span
                      className="sv-mono sv-tabular text-[22px] leading-[1.1] tracking-[-0.03em] truncate"
                      style={{ color: isActiveNode ? 'var(--sv-amber-ink)' : 'var(--sv-ink)', fontWeight: 600 }}
                    >
                      {facts.value}
                    </span>
                    <span className="sv-mono text-[11.5px] truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                      {facts.tag}
                    </span>
                  </button>
                );
              })}

              {/* Center sculpture */}
              <div className="sv-orbit-core" data-testid="kinetic-center-core">
                <div key={`core-${activeBeat ?? 'settled'}`} className="sv-core-swap">
                  <div
                    className="sv-mono text-[34px] leading-[1.05] tracking-[-0.04em] whitespace-nowrap"
                    style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
                  >
                    {core.big}
                  </div>
                  <div
                    className="sv-mono text-[12.5px] mt-1.5 truncate"
                    style={{ color: core.hot ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)', fontWeight: 600 }}
                  >
                    {core.sub}
                  </div>
                </div>
              </div>
            </div>

            {/* Minimal 4-pip progress indicator */}
            <div className="flex items-center justify-center gap-7" data-testid="fs-pips" role="group" aria-label="四拍进度">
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
                    data-testid={`fs-pip-${node.beat}`}
                    data-state={state}
                    data-playing={isPlaying && state === 'active' ? 'true' : 'false'}
                    aria-label={`第 ${node.beat} 拍 · ${PIP_LABEL[node.beat]}（点击定格）`}
                    onClick={() => handleSelectStageBeat(node.beat)}
                    className="sv-pip"
                  >
                    <span
                      key={`pip-${node.beat}-${state}-${isPlaying ? 'p' : 's'}`}
                      className="sv-pip-bar"
                      aria-hidden="true"
                    />
                    <span>0{node.beat}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Lower: Pure Graphic Context Spectrum */}
          <div className="px-11 pt-7 pb-6 flex flex-col justify-between gap-6" style={{ backgroundColor: 'var(--sv-bg)' }}>
            <div className="flex items-end justify-between gap-6">
              <div className="flex flex-wrap items-baseline gap-9">
                <div className="leading-none">
                  <span
                    className="sv-mono sv-tabular text-[38px] tracking-[-0.04em]"
                    style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
                  >
                    {formatTokensCompact(context.totalTokens)}
                  </span>
                  <span className="sv-mono sv-tabular text-sm ml-1.5" style={{ color: 'var(--sv-ink-subtle)' }}>
                    / {formatTokensCompact(context.limitTokens)}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5" data-testid="lens-cache-chip">
                  <b className="sv-mono sv-tabular text-xl leading-tight" style={{ color: 'var(--sv-ink)' }}>
                    {model.cachePct}%
                  </b>
                  <span className="text-[11.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                    {model.cachePct > 0 ? '缓存复用' : '首轮建缓存'}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <b className="sv-mono sv-tabular text-xl leading-tight" style={{ color: 'var(--sv-amber-ink)' }}>
                    {model.netDelta !== 0 ? formatTokenDelta(model.netDelta) : '+0'}
                  </b>
                  <span className="text-[11.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                    本轮新增
                  </span>
                </div>
              </div>

              <div className="flex items-end gap-[7px] h-[34px]" data-testid="cross-turn-cache-trend" aria-label="跨轮缓存命中趋势">
                {cacheTrend.map((pt) => (
                  <button
                    key={pt.turnIndex}
                    type="button"
                    onClick={() => onSelectTurn(pt.turnIndex)}
                    title={`${pt.label} · 缓存命中 ${pt.cachePct}%`}
                    aria-label={`${pt.label} 缓存命中 ${pt.cachePct}%`}
                    className="block w-[18px] rounded-[1px] border-0 p-0 cursor-pointer"
                    style={{
                      height: `${Math.max(4, Math.round((pt.cachePct / 100) * 32))}px`,
                      backgroundColor: pt.isCurrent ? 'var(--sv-amber)' : 'var(--sv-border-strong)',
                    }}
                  />
                ))}
              </div>
            </div>

            <div>
              <div
                data-testid="cache-tape-strip"
                data-beat={activeBeat ?? 'settled'}
                className="sv-tape-pure"
                role="img"
                aria-label={`缓存复用 ${model.cachePct}%，本轮新算 ${model.newPct}%`}
              >
                {prefixPct > 0 && (
                  <div
                    data-testid={hatchPct <= 0 ? 'tape-cached-seg' : undefined}
                    className="sv-tp sv-tp-prefix"
                    style={{ width: `${prefixPct}%` }}
                  />
                )}
                {hatchPct > 0 && (
                  <div data-testid="tape-cached-seg" className="sv-tp sv-tp-hatch" style={{ width: `${hatchPct}%` }} />
                )}
                {newPct > 0 && <div data-testid="tape-new-seg" className="sv-tp sv-tp-new" style={{ width: `${newPct}%` }} />}
                {tailPct > 0 && <div data-testid="tape-tail-seg" className="sv-tp sv-tp-tail" style={{ width: `${tailPct}%` }} />}
              </div>

              <div className="mt-2 flex items-center justify-between gap-3 sv-mono sv-tabular text-[11.5px]" style={{ color: 'var(--sv-ink-muted)' }}>
                <div className="flex items-center gap-[18px]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="sv-swatch-hatch" aria-hidden="true" />
                    复用缓存 {model.cachePct}%
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block w-[9px] h-[9px] rounded-[1px]" style={{ backgroundColor: 'var(--sv-amber)' }} aria-hidden="true" />
                    新算 {model.newPct}%
                  </span>
                </div>
                {context.totalTokens > 0 && (
                  <>
                    <button
                      type="button"
                      data-testid="fs-tail-pin-btn"
                      aria-describedby="sv-remember-fs-tip"
                      className="sv-remember-fs-trigger inline-flex items-center gap-1.5 bg-transparent border-0 p-0 cursor-pointer sv-mono text-[11.5px]"
                      style={{ color: 'var(--sv-ink-muted)' }}
                      {...tapeTip.triggerProps}
                    >
                      <Pin size={11} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
                      尾插 0 击穿
                    </button>
                    <RememberPrinciplePopover
                      id="sv-remember-fs-tip"
                      testId="remember-fs-popover"
                      popoverRef={tapeTip.popoverRef}
                      {...tapeTip.popoverProps}
                    />
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-4 border-t" style={{ borderColor: 'var(--sv-border)' }} data-testid="fs-bucket-grid">
              {(
                [
                  { key: 'system', name: '系统', bucket: systemBucket },
                  { key: 'rules_and_notes', name: '规则与记住', bucket: rulesBucket },
                  { key: 'files_and_tools', name: '文件与工具', bucket: filesBucket },
                  { key: 'conversation', name: '对话', bucket: convBucket },
                ] as const
              ).map((col) => {
                const isSelected = highlightedBucket === col.key;
                const color = isSelected ? 'var(--sv-amber-ink)' : undefined;
                return (
                  <button
                    key={col.key}
                    type="button"
                    data-testid={`fs-bucket-${col.key}`}
                    data-selected={isSelected ? 'true' : 'false'}
                    onClick={() => handleSelectBucket(col.key)}
                    className="sv-fs-bucket"
                  >
                    <span className="text-xs" style={{ color: color ?? 'var(--sv-ink-muted)', fontWeight: isSelected ? 600 : 400 }}>
                      {col.name}
                    </span>
                    <span className="sv-mono sv-tabular text-xl leading-tight" style={{ color: color ?? 'var(--sv-ink)', fontWeight: 600 }}>
                      {formatTokensCompact(col.bucket?.tokens ?? 0)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* RIGHT 36% FOCUSED INSPECTOR — strictly one view at a time */}
        <aside
          data-testid="fs-live-inspector"
          data-view={view}
          aria-label="检视器"
          className="flex flex-col min-h-0"
          style={{ backgroundColor: 'var(--sv-bg)' }}
        >
          <div className="px-7 pt-5 pb-4 border-b flex items-center justify-between gap-3" style={{ borderColor: 'var(--sv-border)' }}>
            <div role="tablist" aria-label="检视内容" className="sv-seg" onKeyDown={handleTabListKeyDown}>
              {views.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="tab"
                  id={`sv-fs-view-tab-${v.id}`}
                  aria-controls="sv-fs-inspector-panel"
                  tabIndex={view === v.id ? 0 : -1}
                  data-testid={`fs-view-${v.id}`}
                  aria-selected={view === v.id}
                  onClick={() => setManualView(v.id)}
                  className={`sv-seg-btn sv-seg-btn-lg ${v.id === 'jsonl' ? 'sv-mono' : ''}`}
                >
                  {v.label}
                  {v.count !== null && <span className="sv-mono sv-tabular ml-1">{v.count}</span>}
                </button>
              ))}
            </div>
            <span
              className="sv-mono text-[11px] inline-flex items-center gap-1.5 shrink-0"
              style={{ color: synced ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)', fontWeight: 600 }}
            >
              <span
                className="inline-block w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: synced ? 'var(--sv-amber)' : 'var(--sv-border-strong)' }}
                aria-hidden="true"
              />
              {synced ? '联动' : '手动'}
            </span>
          </div>

          <div
            key={`ins-${view}-${selectedTurnIndex}`}
            id="sv-fs-inspector-panel"
            role="tabpanel"
            aria-labelledby={`sv-fs-view-tab-${view}`}
            tabIndex={0}
            className="sv-scroll flex-1 min-h-0 px-7 py-6 space-y-5 sv-inspector-enter"
          >
            {/* 执行 */}
            {view === 'exec' && (
              <>
                {execCount === 0 && (
                  <p className="m-0 py-10 text-center text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
                    本轮未调用工具
                  </p>
                )}

                {pendingConfirm && (
                  <div className="sv-step-card" data-tone="hot">
                    <div className="flex items-center justify-between gap-3 sv-mono">
                      <span className="text-sm truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                        {pendingConfirm.toolName} · {pendingConfirm.commandOrPath}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="sv-chip" data-tone="warn">等待确认</span>
                      <span className="sv-chip">{pendingConfirm.trustMode}</span>
                    </div>
                  </div>
                )}

                {svEdited.map((change) => (
                  <div key={change.path} className="sv-step-card" data-tone="hot">
                    <div className="flex items-center justify-between gap-3 sv-mono">
                      <span className="text-sm truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                        edit · {change.path}
                      </span>
                      <span className="text-xs sv-tabular shrink-0" style={{ color: 'var(--sv-ink-muted)' }}>
                        +{change.added} −{change.removed}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="sv-chip" data-tone="ok">安检 ✓</span>
                      <span className="sv-chip">{change.reverted ? '已撤回' : '可撤回 .undo'}</span>
                    </div>
                    {change.diffPreview && (
                      <pre className="sv-diff">
                        {diffContentLines(change.diffPreview)
                          .slice(0, 4)
                          .map((l, i) => (
                            <span key={i} className="sv-diff-line" data-kind={l.startsWith('+') ? 'add' : 'del'}>
                              {l}
                            </span>
                          ))}
                      </pre>
                    )}
                  </div>
                ))}

                {turnToolResults.map((tr) => {
                  const failed = tr.ok === false || tr.interrupted || tr.uncertain;
                  return (
                    <div key={tr.id} className="sv-step-card" data-tone={failed ? 'hot' : undefined}>
                      <div className="flex items-center justify-between gap-3 sv-mono">
                        <span className="text-sm truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                          {tr.tool_name ?? 'tool'}
                        </span>
                        {tr.duration_ms !== undefined && (
                          <span className="text-xs sv-tabular shrink-0" style={{ color: 'var(--sv-ink-muted)' }}>
                            {tr.duration_ms}ms
                          </span>
                        )}
                      </div>
                      {tr.summary && (
                        <div className="sv-mono text-xs truncate -mt-1" style={{ color: 'var(--sv-ink-muted)' }}>
                          {tr.summary}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        <span className="sv-chip" data-tone={failed ? 'warn' : 'ok'}>
                          {tr.interrupted ? '中断' : tr.uncertain ? '不确定' : failed ? '失败' : '通过'}
                        </span>
                      </div>
                    </div>
                  );
                })}

                {turnHooks.map((hook) => (
                  <div key={hook.ruleId} className="sv-step-card">
                    <div className="flex items-center justify-between gap-3 sv-mono">
                      <span className="text-sm truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                        {hook.kind === 'run' ? `⚙ ${hook.summary}` : `💬 ${hook.ruleName}`}
                      </span>
                      {hook.kind === 'run' && (
                        <span className="text-xs sv-tabular shrink-0" style={{ color: 'var(--sv-ink-muted)' }}>
                          exit {hook.exitCode ?? 0}
                          {hook.durationMs ? ` · ${(hook.durationMs / 1000).toFixed(1)}s` : ''}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {hook.kind === 'run' ? (
                        <span className="sv-chip" data-tone={(hook.exitCode ?? 0) === 0 ? 'ok' : 'warn'}>
                          {(hook.exitCode ?? 0) === 0 ? '通过' : '失败'}
                        </span>
                      ) : (
                        <span className="sv-chip">提醒</span>
                      )}
                      <span className="sv-chip">{hook.slot}</span>
                    </div>
                  </div>
                ))}
              </>
            )}

            {/* 文件 */}
            {view === 'files' && (
              <div className="border-t" style={{ borderColor: 'var(--sv-border)' }}>
                {contextFiles.length === 0 ? (
                  <p className="m-0 py-10 text-center text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
                    上下文中暂无文件
                  </p>
                ) : (
                  contextFiles.map((f) => (
                    <div
                      key={f.line}
                      data-testid="fs-file-row"
                      className="py-3 border-b flex items-center justify-between gap-3"
                      style={{ borderColor: 'var(--sv-border)' }}
                    >
                      <div className="min-w-0">
                        <div className="sv-mono text-[12.5px] truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                          {f.path}
                        </div>
                        {f.meta && (
                          <div className="sv-mono text-[11px] truncate mt-0.5" style={{ color: 'var(--sv-ink-subtle)' }}>
                            {f.meta}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {f.size && (
                          <span
                            className="sv-mono sv-tabular text-[11.5px]"
                            style={{
                              color: f.size.startsWith('+') ? 'var(--sv-amber-ink)' : 'var(--sv-ink-muted)',
                              fontWeight: f.size.startsWith('+') ? 600 : 400,
                            }}
                          >
                            {f.size}
                          </span>
                        )}
                        {session.workspace && (
                          <button
                            type="button"
                            className="sv-btn sv-btn-ghost sv-btn-icon"
                            aria-label={`在文件管理器定位 ${f.path}`}
                            title={`定位 ${f.path}`}
                            onClick={() => onRevealPath(`${session.workspace}/${f.path}`)}
                          >
                            <ArrowUpRight size={13} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* 记住 */}
            {view === 'notes' && (
              <>
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="sv-mono text-[11px] uppercase tracking-[0.08em]"
                      style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}
                    >
                      让 AI 记住 · {notesInsight.length}
                    </span>
                    <span className="inline-flex items-center gap-2">
                      <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}>
                        0 缓存击穿
                      </span>
                      <button
                        type="button"
                        aria-label="让 AI 记住 · 原理与实现"
                        aria-describedby="sv-remember-fsnotes-tip"
                        className="sv-remember-fsnotes-trigger sv-btn sv-btn-ghost sv-btn-icon"
                        {...notesTip.triggerProps}
                      >
                        <HelpCircle size={13} aria-hidden="true" />
                      </button>
                      <RememberPrinciplePopover
                        id="sv-remember-fsnotes-tip"
                        testId="remember-fsnotes-popover"
                        popoverRef={notesTip.popoverRef}
                        {...notesTip.popoverProps}
                      />
                    </span>
                  </div>

                  <div className="border-t" style={{ borderColor: 'var(--sv-border)' }}>
                    {notesInsight.map((item, i) => (
                      <div
                        key={`${item.text}-${i}`}
                        className="py-2.5 border-b flex items-center justify-between gap-3 text-[12.5px]"
                        style={{ borderColor: 'var(--sv-border)' }}
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <Pin size={11} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)', flexShrink: 0 }} />
                          <span className="truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                            {item.text}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-2 shrink-0">
                          <span
                            className="sv-mono text-[11px]"
                            style={{ color: item.placement === 'tail' ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)' }}
                          >
                            {item.placement === 'prefix' ? '第 1 轮冻结前缀' : '尾部锚定追加'}
                          </span>
                          {onUpdateNotes && (
                            <button
                              type="button"
                              className="sv-btn sv-btn-ghost sv-btn-icon"
                              aria-label={`移除记住 ${item.text}`}
                              onClick={() => onUpdateNotes(latestNoteTexts.filter((_, idx) => idx !== i))}
                            >
                              <X size={12} aria-hidden="true" />
                            </button>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>

                  {onUpdateNotes && (
                    <div className="flex items-center gap-2">
                      <label htmlFor="sv-fs-note-input" className="sv-sr-only">
                        新增让 AI 记住
                      </label>
                      <input
                        id="sv-fs-note-input"
                        data-testid="fs-note-input"
                        type="text"
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        onKeyDown={handleNoteKeyDown}
                        placeholder="新增一条…"
                        className="flex-1 h-8 px-2.5 rounded-[3px] text-xs"
                        style={{
                          backgroundColor: 'var(--sv-card)',
                          border: '1px solid var(--sv-border-strong)',
                          color: 'var(--sv-ink)',
                        }}
                      />
                      <button type="button" className="sv-btn text-xs" disabled={!noteDraft.trim()} onClick={handleAddNote}>
                        <Plus size={12} aria-hidden="true" />
                        添加
                      </button>
                    </div>
                  )}
                </section>

                {enabledRules.length > 0 && (
                  <section className="space-y-2">
                    <span
                      className="sv-mono text-[11px] uppercase tracking-[0.08em]"
                      style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}
                    >
                      规则 · {enabledRules.length}
                    </span>
                    <div className="border-t" style={{ borderColor: 'var(--sv-border)' }}>
                      {enabledRules.map((r) => (
                        <div
                          key={r.id}
                          className="py-2 border-b flex items-center justify-between gap-3 text-xs"
                          style={{ borderColor: 'var(--sv-border)' }}
                        >
                          <span className="truncate" style={{ color: 'var(--sv-ink)' }}>
                            {r.name}
                          </span>
                          <span className="inline-flex items-center gap-1.5 shrink-0">
                            <span className="sv-chip" data-tone={r.actionKind === 'run' ? 'warn' : undefined}>
                              {ruleActionBadge(r.actionKind)}
                            </span>
                            <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                              {SLOT_SHORT[r.slot]}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {systemBucket && systemBucket.preview.length > 0 && (
                  <section className="space-y-2">
                    <span
                      className="sv-mono text-[11px] uppercase tracking-[0.08em]"
                      style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}
                    >
                      固定前缀 · {formatTokensCompact(systemBucket.tokens)}
                    </span>
                    <ul className="m-0 pl-0 list-none space-y-1 text-[11.5px]" style={{ color: 'var(--sv-ink-muted)' }}>
                      {systemBucket.preview.map((line, i) => (
                        <li key={i} className="truncate">
                          {line}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </>
            )}

            {/* JSONL */}
            {view === 'jsonl' && (
              <>
                {latestThought?.summary && (
                  <div className="sv-step-card">
                    <div className="flex items-center justify-between gap-2 sv-mono text-xs">
                      <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>ThoughtBlock</span>
                      {latestThought.opaque && (
                        <span className="truncate" style={{ color: 'var(--sv-ink-subtle)' }}>
                          {latestThought.opaque.wire}
                        </span>
                      )}
                    </div>
                    <p className="m-0 text-[12.5px] leading-[1.65]" style={{ color: 'var(--sv-ink-muted)' }}>
                      {latestThought.summary}
                    </p>
                  </div>
                )}

                <div className="sv-card p-3.5 sv-mono text-[11.5px] leading-[1.7]" data-testid="fs-jsonl-tail">
                  {jsonlTail.length === 0 ? (
                    <span style={{ color: 'var(--sv-ink-subtle)' }}>等待首轮写入</span>
                  ) : (
                    jsonlTail.map((e) => (
                      <div key={e.id} className="flex items-baseline gap-2.5 min-w-0">
                        <span className="shrink-0" style={{ color: 'var(--sv-ink-subtle)' }}>
                          {e.id.slice(0, 10)}
                        </span>
                        <span
                          className="w-[76px] shrink-0"
                          style={{ color: e.type === 'tool_result' ? 'var(--sv-amber-ink)' : 'var(--sv-ink)', fontWeight: 600 }}
                        >
                          {e.type}
                        </span>
                        <span className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                          {e.summary ?? e.text?.slice(0, 48) ?? e.branch_label ?? (e.items ? `notes(${e.items.length})` : '')}
                        </span>
                      </div>
                    ))
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 sv-mono text-[11.5px]">
                  <span className="truncate" style={{ color: 'var(--sv-ink-subtle)' }} title={session.jsonlPath}>
                    {session.jsonlPath}
                  </span>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer sv-mono text-[11.5px] shrink-0 hover:underline underline-offset-2"
                    style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
                    onClick={onRevealJsonl}
                  >
                    打开 .jsonl
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                </div>
              </>
            )}
          </div>

          <div
            className="h-11 shrink-0 px-7 border-t flex items-center justify-between gap-2 text-xs sv-mono"
            style={{ backgroundColor: 'var(--sv-stage)', borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
          >
            <span className="truncate" title={session.model}>
              {session.model}
            </span>
            <button
              type="button"
              data-testid="fs-open-jsonl-btn"
              className="inline-flex items-center gap-1 bg-transparent border-0 p-0 text-xs sv-mono cursor-pointer hover:underline underline-offset-2 shrink-0"
              style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
              onClick={onRevealJsonl}
            >
              打开 .jsonl
              <ArrowUpRight size={12} aria-hidden="true" />
            </button>
          </div>
        </aside>
      </div>
    );
  }

  /* ==================== TAB 2: QUIET SPLIT BRANCH EXPLORER ==================== */
  if (activeTab === 'branches') {
    const selectedBranch =
      branchNodes.find((n) => n.entry.id === selectedBranchId) ?? branchNodes[branchNodes.length - 1] ?? null;
    const pairedReplies = selectedBranch
      ? entries.filter((e) => e.parent === selectedBranch.entry.id && e.type === 'assistant')
      : [];

    return (
      <div className="sv-fs-body flex-1 min-h-0" data-testid="fs-branches-split">
        <section className="sv-scroll px-11 py-8 border-r space-y-4" style={{ backgroundColor: 'var(--sv-stage)', borderColor: 'var(--sv-border)' }}>
          <div className="flex items-center justify-between gap-2">
            <span
              className="sv-mono text-[11px] uppercase tracking-[0.1em]"
              style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}
            >
              因果树 · {branchNodes.length}
            </span>
            <button type="button" data-testid="lens-fork-btn" className="sv-btn text-xs" onClick={onForkCurrent}>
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
                        {turnNumber > 0 ? `T${String(turnNumber).padStart(2, '0')}` : '分叉点'}
                      </span>
                      {entry.branch_label && (
                        <span className="text-[10.5px] px-1.5 py-0.5 rounded-[2px]" style={{ backgroundColor: 'var(--sv-hover)', color: 'var(--sv-ink-muted)' }}>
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

        <aside className="sv-scroll px-7 py-8 space-y-4" style={{ backgroundColor: 'var(--sv-bg)' }}>
          {selectedBranch ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--sv-border)' }}>
                <span className="sv-mono text-xs" style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}>
                  {selectedBranch.turnNumber > 0 ? `T${String(selectedBranch.turnNumber).padStart(2, '0')}` : '分叉点'} ·{' '}
                  {selectedBranch.entry.id}
                </span>
                <div className="flex items-center gap-2">
                  <button type="button" className="sv-btn text-xs" onClick={() => onForkFromEntry(selectedBranch.entry.id)}>
                    <GitBranch size={12} aria-hidden="true" />
                    从此处分叉
                  </button>
                  <button type="button" className="sv-btn sv-btn-ink text-xs" onClick={() => onJumpToEntry(selectedBranch.entry)}>
                    跳转
                  </button>
                </div>
              </div>

              <p className="m-0 text-sm leading-[1.6]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                {selectedBranch.entry.text ?? selectedBranch.entry.branch_label ?? '分叉起点'}
              </p>

              {pairedReplies.map((rep) => (
                <div key={rep.id} className="sv-step-card">
                  <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                    {rep.id}
                  </span>
                  <p className="m-0 text-xs leading-[1.65] whitespace-pre-wrap" style={{ color: 'var(--sv-ink-muted)' }}>
                    {rep.text?.slice(0, 420) ?? '（无正文）'}
                  </p>
                </div>
              ))}
            </>
          ) : (
            <p className="m-0 text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
              暂无分支
            </p>
          )}
        </aside>
      </div>
    );
  }

  /* ==================== TAB 3: QUIET 5-SLOT HORIZONTAL RULE KANBAN ==================== */
  return (
    <div data-testid="fs-rules-kanban" className="flex-1 min-h-0 flex flex-col px-8 py-6 space-y-4 overflow-y-auto" style={{ backgroundColor: 'var(--sv-bg)' }}>
      <div className="flex items-center justify-between gap-2">
        <span className="sv-mono text-[11px] uppercase tracking-[0.1em]" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>
          5 SLOT × ACTION
        </span>
        <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
          run · 静态 argv · 30s · ≤2
        </span>
      </div>

      {creatingSlot && (
        <form onSubmit={handleSubmitKanbanRule} data-testid="create-rule-form" className="sv-card p-4 space-y-3 text-xs" style={{ borderColor: 'var(--sv-amber)' }}>
          <div className="flex items-center justify-between gap-2">
            <span className="sv-mono" style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}>
              + {KANBAN_SLOTS.find((s) => s.slot === creatingSlot)?.code}
            </span>
            <button type="button" className="sv-btn sv-btn-ghost sv-btn-icon" aria-label="取消新增规则" onClick={() => setCreatingSlot(null)}>
              <X size={13} aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label htmlFor="sv-kb-name" className="block text-[11px]" style={{ fontWeight: 600 }}>
                名称
              </label>
              <input
                id="sv-kb-name"
                data-testid="rule-name-input"
                type="text"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                className="w-full h-8 px-2.5 rounded-[3px] text-xs"
                style={{ backgroundColor: 'var(--sv-bg)', border: '1px solid var(--sv-border-strong)', color: 'var(--sv-ink)' }}
                autoFocus
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="sv-kb-action" className="block text-[11px]" style={{ fontWeight: 600 }}>
                动作
              </label>
              <select
                id="sv-kb-action"
                data-testid="rule-action-select"
                value={ruleAction}
                onChange={(e) => setRuleAction(e.target.value as RuleActionKind)}
                className="w-full h-8 px-2 rounded-[3px] text-xs"
                style={{ backgroundColor: 'var(--sv-bg)', border: '1px solid var(--sv-border-strong)', color: 'var(--sv-ink)' }}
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
                {ruleAction === 'run' ? 'argv' : '内容'}
              </label>
              <input
                id="sv-kb-payload"
                data-testid={ruleAction === 'run' ? 'rule-argv-input' : 'rule-desc-input'}
                type="text"
                value={ruleAction === 'run' ? ruleArgvText : ruleDesc}
                onChange={(e) => (ruleAction === 'run' ? setRuleArgvText(e.target.value) : setRuleDesc(e.target.value))}
                placeholder={ruleAction === 'run' ? 'cargo check --quiet' : ''}
                className={`w-full h-8 px-2.5 rounded-[3px] text-xs ${ruleAction === 'run' ? 'sv-mono' : ''}`}
                style={{ backgroundColor: 'var(--sv-bg)', border: '1px solid var(--sv-border-strong)', color: 'var(--sv-ink)' }}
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
              保存
            </button>
          </div>
        </form>
      )}

      <div className="sv-kanban-5 flex-1">
        {KANBAN_SLOTS.map(({ slot, code, name }) => {
          const slotRules = rules.filter((r) => r.slot === slot);
          return (
            <section key={slot} data-testid={`kanban-slot-${slot}`} className="sv-kanban-col" aria-label={`${code} ${name}`}>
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
                  {slotRules.map((rule) => {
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
                          <span className="sv-chip shrink-0" data-tone={isRun ? 'warn' : undefined}>
                            {ruleActionBadge(rule.actionKind)}
                          </span>
                        </div>
                        {rule.argv && (
                          <div className="sv-mono text-[11px] leading-snug break-words" style={{ color: 'var(--sv-ink-muted)' }}>
                            {JSON.stringify(rule.argv)}
                          </div>
                        )}
                        <div className="flex items-center justify-between pt-0.5 text-[10.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                          <span>{rule.scope === 'global' ? '全局' : '项目 · 哈希确认'}</span>
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input type="checkbox" checked={rule.enabled} onChange={() => onSaveRule({ ...rule, enabled: !rule.enabled })} />
                            <span>{rule.enabled ? '启用' : '停用'}</span>
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                data-testid={`kanban-add-rule-${slot}`}
                onClick={() => openKanbanCreate(slot)}
                className="w-full py-1.5 px-2 rounded-[2px] text-[11.5px] cursor-pointer bg-transparent transition-colors hover:bg-[var(--sv-hover)] inline-flex items-center justify-center gap-1"
                style={{ border: '1px dashed var(--sv-border-strong)', color: 'var(--sv-ink-muted)' }}
              >
                <Plus size={12} aria-hidden="true" />
                新增
              </button>
            </section>
          );
        })}
      </div>
    </div>
  );
}
