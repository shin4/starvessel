import { useMemo, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { GitBranch, Pin, Plus, X } from 'lucide-react';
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
import { getT, useT } from '../i18n';
import {
  deriveCrossTurnCacheTrend,
  deriveKineticLoopModel,
  formatTokensCompact,
  type KineticBeatNum,
  type KineticPlaybackController,
} from './LoopKineticStage';
import { BUCKET_SPEC, rulerScaleMarks } from './context-ruler';
import { DiffLine } from './DiffDialog';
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

const KANBAN_SLOTS: { slot: RuleSlot; code: string }[] = [
  { slot: 'before_prompt', code: '01' },
  { slot: 'before_tool', code: '02' },
  { slot: 'after_tool', code: '03' },
  { slot: 'on_stuck', code: '04' },
  { slot: 'before_stop', code: '05' },
];

const SLOT_SHORT: Record<RuleSlot, string> = {
  before_prompt: '01',
  before_tool: '02',
  after_tool: '03',
  on_stuck: '04',
  before_stop: '05',
};

const BUCKET_VIEW: Record<BucketKey, InspectorView> = {
  system: 'notes',
  rules_and_notes: 'notes',
  files_and_tools: 'files',
  conversation: 'jsonl',
};

function ruleActionBadge(kind: RuleActionKind): string {
  const badge = getT().lens.actionBadge;
  switch (kind) {
    case 'run':
      return badge.run;
    case 'ask':
      return badge.ask;
    case 'skip':
      return badge.skip;
    case 'allow':
      return badge.allow;
    case 'pause':
      return badge.pause;
    default:
      return badge.hint;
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
  const messages = useT();
  const t = messages.lens;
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
        messages,
      }),
    [beat, context, entries, selectedTurnIndex, session.workspace, rules, isRunning, pendingConfirm, messages],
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
      chain.push(t.ruleReminder);
    }
    return chain.join(' → ');
  }, [svEdited, turnToolResults, turnHooks, t]);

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
      setRuleError(t.ruleNameRequired);
      return;
    }
    let argv: string[] | undefined;
    if (ruleAction === 'run') {
      const raw = ruleArgvText.trim();
      if (!raw) {
        setRuleError(t.ruleArgvRequired);
        return;
      }
      if (/[|&;`$()<>]/.test(raw)) {
        setRuleError(t.ruleShellForbidden);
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
      description: ruleDesc.trim() || (argv ? t.staticRun(argv.join(' ')) : name),
      argv,
      timeoutSecs: ruleAction === 'run' ? 30 : undefined,
      maxTriggersPerRun: ruleAction === 'run' ? 2 : undefined,
    });
    setCreatingSlot(null);
    setRuleName('');
    setRuleDesc('');
    setRuleError(null);
  };

  /* ==================== TAB 1: 64% LOOP + CONTEXT | 36% INSPECTOR ==================== */
  if (activeTab === 'context') {
    const waitingOnUser = activeBeat === null && Boolean(pendingConfirm);

    const cells: Record<KineticBeatNum, { name: string; value: string; tag: string }> = {
      1: {
        name: messages.common.beats[0],
        value: formatTokensCompact(context.totalTokens),
        tag:
          context.totalTokens === 0
            ? t.pendingSend
            : model.cachePct > 0
              ? t.assembledReused(model.cachePct)
              : t.assembledFirstTurn,
      },
      2: {
        name: messages.common.beats[1],
        value: isRunning && beat.stage === 'reason' ? '…' : thinkElapsed ?? (latestThought ? t.reasoned : '–'),
        tag: latestThought?.summary ? t.thoughtSummary(latestThought.summary.length) : t.directAnswer,
      },
      3: {
        name: messages.common.beats[2],
        value: pendingConfirm ? t.waitingValue : model.hasTools ? t.steps(model.toolActivityCount) : t.passThrough,
        tag: pendingConfirm
          ? `${pendingConfirm.toolName} · ${pendingConfirm.commandOrPath}`
          : model.hasTools
            ? toolChain || toolTags.join(' · ')
            : t.notCalled,
      },
      4: {
        name: messages.common.beats[3],
        value: model.netDelta !== 0 ? formatTokenDelta(model.netDelta) : '–',
        tag: pendingConfirm ? t.answerPending : isRunning ? t.answerStreaming : firstAssistant?.text ? t.answerWritten : '–',
      },
    };

    const views: { id: InspectorView; label: string; count: number | null }[] = [
      { id: 'exec', label: t.viewExec, count: execCount },
      { id: 'files', label: t.viewFiles, count: contextFiles.length },
      { id: 'notes', label: t.viewNotes, count: notesInsight.length },
      { id: 'jsonl', label: 'JSONL', count: null },
    ];

    const jsonlTail = (turnEntries.length > 0 ? turnEntries : entries).slice(-8);
    const limit = Math.max(1, context.limitTokens);
    const usedShare = Math.min(100, (context.totalTokens / limit) * 100);
    const cachedLimitShare = Math.min(usedShare, (Math.max(0, context.cachedTokens) / limit) * 100);
    const scaleMarks = rulerScaleMarks(limit);
    const bucketRows = BUCKET_SPEC.map((spec) => ({
      ...spec,
      bucket: context.buckets.find((b) => b.key === spec.key),
    }));
    const turnLabel = `T${String(selectedTurnIndex).padStart(2, '0')}`;

    return (
      <div className="sv-fs-body flex-1 min-h-0" data-testid="fs-context-observatory">
        <section className="sv-fs-stage sv-scroll border-r" style={{ borderColor: 'var(--sv-border)' }} aria-label={t.stageAria}>
          {/* The loop: four beats on one track. Static until the demo button is pressed. */}
          <div data-testid="loop-kinetic-stage" data-active-beat={activeBeat ?? 'settled'}>
            <div className="sv-label flex items-center justify-between pb-4">
              <span>{t.loopOf(turnLabel)}</span>
              {turnElapsed && <span style={{ letterSpacing: 0 }}>{t.elapsed(turnElapsed)}</span>}
            </div>

            <div className="sv-track" data-testid="fs-pips" role="group" aria-label={t.pipsAria}>
              {model.nodes.map((node) => {
                const state =
                  activeBeat === node.beat
                    ? 'active'
                    : activeBeat !== null && node.beat < activeBeat
                      ? 'done'
                      : activeBeat === null && context.totalTokens > 0 && !node.dimmed
                        ? 'done'
                        : 'idle';
                const isWait = waitingOnUser && node.beat === 3;
                const cell = cells[node.beat];
                return (
                  <button
                    key={node.id}
                    type="button"
                    data-testid={`fs-pip-${node.beat}`}
                    data-state={state}
                    data-wait={isWait ? 'true' : 'false'}
                    data-playing={isPlaying && state === 'active' ? 'true' : 'false'}
                    aria-label={t.pipAria(node.beat, t.pip[node.beat])}
                    onClick={() => handleSelectStageBeat(node.beat)}
                    className="sv-track-cell"
                  >
                    <span className="sv-track-head">
                      <span className="sv-num">0{node.beat}</span>
                      <span>{cell.name}</span>
                    </span>
                    <span className="sv-track-value">{cell.value}</span>
                    <span className="sv-track-tag">{cell.tag}</span>
                  </button>
                );
              })}
            </div>

            {model.hasTools || pendingConfirm ? (
              <>
                <div className="sv-track-return" aria-hidden="true" />
                <p className="m-0 pt-2 text-[12.5px]" style={{ color: 'var(--sv-ink-muted)' }}>
                  {t.returnFlow}
                </p>
              </>
            ) : (
              <p className="m-0 pt-3 text-[12.5px]" style={{ color: 'var(--sv-ink-muted)' }}>
                {context.totalTokens > 0 ? t.noToolsThisTurn : t.awaitingFirstSend}
              </p>
            )}
          </div>

          {/* The context window: one ruler against the limit, one tape for what was reused vs computed */}
          <div className="pt-12">
            <div className="flex items-center justify-between gap-4">
              <span className="sv-label">{t.contextWindow}</span>
              <div className="flex items-center gap-[18px] text-[12.5px]" style={{ color: 'var(--sv-ink-muted)' }}>
                <span className="inline-flex items-center gap-1.5" data-testid="lens-cache-chip">
                  <span className="sv-swatch sv-hatch" aria-hidden="true" />
                  {model.cachePct > 0 ? t.cacheReused(model.cachePct) : t.firstTurnCache}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="sv-swatch" data-kind="new" aria-hidden="true" />
                  {t.fresh} <span className="sv-num">{model.newPct}%</span>
                </span>
                {context.totalTokens > 0 && (
                  <>
                    <button
                      type="button"
                      data-testid="fs-tail-pin-btn"
                      aria-describedby="sv-remember-fs-tip"
                      className="sv-remember-fs-trigger sv-link inline-flex items-center gap-1.5"
                      {...tapeTip.triggerProps}
                    >
                      <Pin size={11} aria-hidden="true" />
                      {t.tailPin}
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

            <div className="flex items-end justify-between gap-6 pt-3">
              <div className="flex items-baseline gap-2.5">
                <span className="sv-fs-total">{formatTokensCompact(context.totalTokens)}</span>
                <span className="sv-num text-[15px]" style={{ color: 'var(--sv-ink-muted)' }}>
                  / {formatTokensCompact(limit)}
                </span>
              </div>
              <div className="flex items-end gap-6">
                <span className="sv-num text-[13px] pb-0.5" style={{ color: 'var(--sv-ink-muted)' }}>
                  {t.thisTurn(model.netDelta !== 0 ? formatTokenDelta(model.netDelta) : '+0')}
                </span>
                <div className="sv-trend" data-testid="cross-turn-cache-trend" aria-label={t.trendAria}>
                  {cacheTrend.map((pt) => (
                    <button
                      key={pt.turnIndex}
                      type="button"
                      onClick={() => onSelectTurn(pt.turnIndex)}
                      title={t.trendPointTitle(pt.label, pt.cachePct)}
                      aria-label={t.trendPointAria(pt.label, pt.cachePct)}
                      data-current={pt.isCurrent ? 'true' : 'false'}
                      style={{ blockSize: `${Math.max(3, Math.round((pt.cachePct / 100) * 28))}px` }}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* Against the limit */}
            <div className="sv-ruler-h mt-4" aria-hidden="true">
              <div className="sv-ruler-h-bar">
                {cachedLimitShare > 0 && <span className="sv-hatch" style={{ inlineSize: `${cachedLimitShare}%` }} />}
                {usedShare - cachedLimitShare > 0 && (
                  <span data-kind="new" style={{ inlineSize: `${usedShare - cachedLimitShare}%` }} />
                )}
              </div>
              <div className="sv-ruler-h-scale">
                {scaleMarks.map((m) => (
                  <span key={m}>{m}</span>
                ))}
              </div>
            </div>

            {/* Zoomed to what is used */}
            <div
              data-testid="cache-tape-strip"
              data-beat={activeBeat ?? 'settled'}
              className="sv-tape sv-tape-lg mt-3"
              role="img"
              aria-label={t.tapeAria(model.cachePct, model.newPct)}
            >
              {cachedPct > 0 && <div data-testid="tape-cached-seg" className="sv-hatch" style={{ width: `${cachedPct}%` }} />}
              {newPct > 0 && <div data-testid="tape-new-seg" data-kind="new" style={{ width: `${newPct}%` }} />}
              {tailPct > 0 && <div data-testid="tape-tail-seg" data-kind="tail" style={{ width: `${tailPct}%` }} />}
            </div>
            <div className="sv-tape-keys" aria-hidden="true">
              {bucketRows.map((row) => {
                const share = (Math.max(0, row.bucket?.tokens ?? 0) / bucketTotal) * 100;
                return share > 0 ? (
                  <span key={row.key} style={{ inlineSize: `${share}%` }}>
                    {row.num}
                  </span>
                ) : null;
              })}
            </div>

            <div className="sv-table mt-7" data-testid="fs-bucket-grid">
              <div className="sv-table-head">
                <span>{t.colBucket}</span>
                <span>{t.colName}</span>
                <span>{t.colContents}</span>
                <span className="text-right">tokens</span>
                <span className="text-right">{t.colShare}</span>
              </div>
              {bucketRows.map((row) => {
                const tokens = Math.max(0, row.bucket?.tokens ?? 0);
                const isSelected = highlightedBucket === row.key;
                const preview = row.bucket?.preview ?? [];
                return (
                  <button
                    key={row.key}
                    type="button"
                    data-testid={`fs-bucket-${row.key}`}
                    data-selected={isSelected ? 'true' : 'false'}
                    onClick={() => handleSelectBucket(row.key)}
                    className="sv-table-row"
                  >
                    <span className="sv-num" style={{ color: 'var(--sv-ink-subtle)' }}>
                      {row.num}
                    </span>
                    <span style={{ fontWeight: 600 }}>{messages.common.buckets[row.key]}</span>
                    <span className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                      {preview.length > 0 ? preview.slice(0, 2).join(' · ') : tokens > 0 ? '—' : t.bucketEmpty}
                    </span>
                    <span className="sv-num text-right" style={{ fontWeight: 600 }}>
                      {formatTokensCompact(tokens)}
                    </span>
                    <span className="sv-num text-right" style={{ color: 'var(--sv-ink-muted)' }}>
                      {Math.round((tokens / bucketTotal) * 100)}%
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* 36% inspector — strictly one view at a time */}
        <aside data-testid="fs-live-inspector" data-view={view} aria-label={t.inspectorAria} className="flex flex-col min-h-0">
          <div className="px-10 pt-7 flex items-end justify-between gap-3">
            <div role="tablist" aria-label={t.inspectorTabsAria} className="flex items-center gap-5" onKeyDown={handleTabListKeyDown}>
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
                  className="sv-swiss-tab sv-swiss-tab-sm"
                >
                  {v.label}
                  {v.count !== null && <span className="sv-num ml-1">{v.count}</span>}
                </button>
              ))}
            </div>
            <span className="sv-label shrink-0 pb-2" style={{ letterSpacing: 0 }}>
              {synced ? t.synced(turnLabel) : t.manual}
            </span>
          </div>

          <div
            key={`ins-${view}-${selectedTurnIndex}`}
            id="sv-fs-inspector-panel"
            role="tabpanel"
            aria-labelledby={`sv-fs-view-tab-${view}`}
            tabIndex={0}
            className="sv-scroll flex-1 min-h-0 px-10 pb-6"
          >
            {view === 'exec' && (
              <div className="sv-rows sv-rows-top">
                {execCount === 0 && <p className="sv-empty">{t.noToolsCalled}</p>}

                {pendingConfirm && (
                  <div className="sv-fact">
                    <div className="sv-fact-head">
                      <span className="sv-mono truncate">
                        <span style={{ color: 'var(--sv-ink-muted)', fontWeight: 400 }}>{pendingConfirm.toolName}</span>
                        {'　'}
                        {pendingConfirm.commandOrPath}
                      </span>
                      <span className="sv-wait shrink-0">
                        <span className="sv-mark" data-kind="wait" aria-hidden="true" />
                        {t.waitingBadge}
                      </span>
                    </div>
                    <p className="sv-fact-note">{pendingConfirm.reason || pendingConfirm.title}</p>
                  </div>
                )}

                {svEdited.map((change) => (
                  <div key={change.path} className="sv-fact">
                    <div className="sv-fact-head">
                      <span className="sv-mono truncate">
                        <span style={{ color: 'var(--sv-ink-muted)', fontWeight: 400 }}>edit</span>
                        {'　'}
                        {change.path}
                      </span>
                      <span className="sv-num shrink-0" style={{ color: 'var(--sv-ink-muted)', fontWeight: 400 }}>
                        +{change.added} −{change.removed}
                      </span>
                    </div>
                    <p className="sv-fact-note">{t.pathChecked} · {change.reverted ? t.reverted : t.undoable}</p>
                    {change.diffPreview && (
                      <pre className="sv-diff">
                        {diffContentLines(change.diffPreview)
                          .slice(0, 4)
                          .map((l, i) => (
                            <DiffLine key={i} line={l} />
                          ))}
                      </pre>
                    )}
                  </div>
                ))}

                {turnToolResults.map((tr) => {
                  const failed = tr.ok === false || tr.interrupted || tr.uncertain;
                  return (
                    <div key={tr.id} className="sv-fact">
                      <div className="sv-fact-head">
                        <span className="sv-mono truncate">{tr.tool_name ?? 'tool'}</span>
                        <span className="sv-num shrink-0" style={{ color: 'var(--sv-ink-muted)', fontWeight: failed ? 600 : 400 }}>
                          {tr.interrupted ? t.toolInterrupted : tr.uncertain ? t.toolUncertain : failed ? t.toolFailed : t.toolPassed}
                          {tr.duration_ms !== undefined ? ` · ${tr.duration_ms}ms` : ''}
                        </span>
                      </div>
                      {tr.summary && <p className="sv-fact-note sv-mono truncate">{tr.summary}</p>}
                    </div>
                  );
                })}

                {turnHooks.map((hook) => (
                  <div key={hook.ruleId} className="sv-fact">
                    <div className="sv-fact-head">
                      <span className="truncate">{hook.ruleName}</span>
                      <span className="sv-num shrink-0" style={{ color: 'var(--sv-ink-muted)', fontWeight: 400 }}>
                        {hook.slot}
                      </span>
                    </div>
                    <p className="sv-fact-note">
                      {hook.kind === 'run' ? (
                        <>
                          {t.hookRun}
                          {'　'}
                          <span className="sv-mono">{hook.summary}</span>
                          {'　'}exit {hook.exitCode ?? 0}
                          {hook.durationMs ? ` · ${(hook.durationMs / 1000).toFixed(1)}s` : ''}
                        </>
                      ) : (
                        <>
                          {t.hookHint}
                          {'　'}
                          {hook.summary !== hook.ruleName ? hook.summary : ''}
                        </>
                      )}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {view === 'files' && (
              <div className="sv-rows sv-rows-top">
                {contextFiles.length === 0 ? (
                  <p className="sv-empty">{t.noFiles}</p>
                ) : (
                  contextFiles.map((f) => (
                    <div key={f.line} data-testid="fs-file-row" className="sv-fact">
                      <div className="sv-fact-head">
                        <span className="sv-mono truncate">{f.path}</span>
                        <span className="inline-flex items-center gap-3 shrink-0">
                          {f.size && (
                            <span className="sv-num" style={{ color: 'var(--sv-ink-muted)', fontWeight: f.size.startsWith('+') ? 600 : 400 }}>
                              {f.size}
                            </span>
                          )}
                          {session.workspace && (
                            <button
                              type="button"
                              className="sv-link"
                              style={{ fontWeight: 400 }}
                              aria-label={t.revealAria(f.path)}
                              title={t.revealTitle(f.path)}
                              onClick={() => onRevealPath(`${session.workspace}/${f.path}`)}
                            >
                              {t.reveal}
                            </button>
                          )}
                        </span>
                      </div>
                      {f.meta && <p className="sv-fact-note sv-mono truncate">{f.meta}</p>}
                    </div>
                  ))
                )}
              </div>
            )}

            {view === 'notes' && (
              <>
                <section>
                  <div className="sv-label flex items-center justify-between gap-2 pt-5 pb-2">
                    <span>{t.notesHeading(notesInsight.length)}</span>
                    <span className="inline-flex items-center gap-3" style={{ letterSpacing: 0 }}>
                      <span>{t.zeroBusts}</span>
                      <button
                        type="button"
                        aria-label={messages.remember.title}
                        aria-describedby="sv-remember-fsnotes-tip"
                        className="sv-remember-fsnotes-trigger sv-link"
                        {...notesTip.triggerProps}
                      >
                        {t.principle}
                      </button>
                      <RememberPrinciplePopover
                        id="sv-remember-fsnotes-tip"
                        testId="remember-fsnotes-popover"
                        popoverRef={notesTip.popoverRef}
                        {...notesTip.popoverProps}
                      />
                    </span>
                  </div>

                  <div className="sv-rows">
                    {notesInsight.map((item, i) => (
                      <div key={`${item.text}-${i}`} className="sv-fact">
                        <div className="sv-fact-head">
                          <span className="truncate">{item.text}</span>
                          <span className="inline-flex items-center gap-3 shrink-0" style={{ fontWeight: 400 }}>
                            <span className="text-[11.5px]" style={{ color: 'var(--sv-ink-muted)' }}>
                              {item.placement === 'prefix' ? t.placementPrefix : t.placementTail}
                            </span>
                            {onUpdateNotes && (
                              <button
                                type="button"
                                className="sv-link inline-flex"
                                aria-label={t.removeNote(item.text)}
                                onClick={() => onUpdateNotes(latestNoteTexts.filter((_, idx) => idx !== i))}
                              >
                                <X size={12} aria-hidden="true" />
                              </button>
                            )}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>

                  {onUpdateNotes && (
                    <div className="flex items-center gap-3 pt-1">
                      <label htmlFor="sv-fs-note-input" className="sv-sr-only">
                        {t.addNoteLabel}
                      </label>
                      <input
                        id="sv-fs-note-input"
                        data-testid="fs-note-input"
                        type="text"
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        onKeyDown={handleNoteKeyDown}
                        placeholder={t.addNotePlaceholder}
                        className="sv-input-line"
                      />
                      <button type="button" className="sv-link text-[13px]" data-strong="true" disabled={!noteDraft.trim()} onClick={handleAddNote}>
                        {t.addNote}
                      </button>
                    </div>
                  )}
                </section>

                {enabledRules.length > 0 && (
                  <section>
                    <div className="sv-label pt-7 pb-2">{t.rulesHeading(enabledRules.length)}</div>
                    <div className="sv-rows">
                      {enabledRules.map((r) => (
                        <div key={r.id} className="sv-fact">
                          <div className="sv-fact-head" style={{ fontWeight: 400 }}>
                            <span className="truncate">{r.name}</span>
                            <span className="sv-num text-[11.5px] shrink-0" style={{ color: 'var(--sv-ink-muted)' }}>
                              {ruleActionBadge(r.actionKind)} · {SLOT_SHORT[r.slot]}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {systemBucket && systemBucket.preview.length > 0 && (
                  <section>
                    <div className="sv-label pt-7 pb-2">{t.fixedPrefix(formatTokensCompact(systemBucket.tokens))}</div>
                    <ul className="m-0 p-0 list-none text-[12.5px] leading-[1.7]" style={{ color: 'var(--sv-ink-muted)' }}>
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

            {view === 'jsonl' && (
              <>
                {latestThought?.summary && (
                  <div className="sv-rows sv-rows-top">
                    <div className="sv-fact">
                      <div className="sv-fact-head">
                        <span className="sv-mono">ThoughtBlock</span>
                        {latestThought.opaque && (
                          <span className="sv-mono truncate" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 400 }}>
                            {latestThought.opaque.wire}
                          </span>
                        )}
                      </div>
                      <p className="sv-fact-note" style={{ lineHeight: 1.65 }}>
                        {latestThought.summary}
                      </p>
                    </div>
                  </div>
                )}

                <div className="sv-label pt-6 pb-2">{t.writtenThisTurn}</div>
                <div className="sv-jsonl" data-testid="fs-jsonl-tail">
                  {jsonlTail.length === 0 ? (
                    <span style={{ color: 'var(--sv-ink-subtle)' }}>{t.awaitingFirstWrite}</span>
                  ) : (
                    jsonlTail.map((e) => (
                      <div key={e.id}>
                        <span style={{ color: 'var(--sv-ink-subtle)' }}>{e.id.slice(0, 10)}</span>
                        <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>{e.type}</span>
                        <span className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                          {e.summary ?? e.text?.slice(0, 48) ?? e.branch_label ?? (e.items ? `notes(${e.items.length})` : '')}
                        </span>
                      </div>
                    ))
                  )}
                </div>

                <p className="m-0 pt-3 sv-mono text-[11.5px] truncate" style={{ color: 'var(--sv-ink-subtle)' }} title={session.jsonlPath}>
                  {session.jsonlPath}
                </p>
              </>
            )}
          </div>

          <div
            className="h-11 shrink-0 mx-10 border-t flex items-center justify-between gap-2 text-xs sv-mono"
            style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
          >
            <span className="truncate" title={session.model}>
              {session.model}
            </span>
            <button type="button" data-testid="fs-open-jsonl-btn" className="sv-link shrink-0" data-strong="true" onClick={onRevealJsonl}>
              {t.openJsonl}
            </button>
          </div>
        </aside>
      </div>
    );
  }

  /* ==================== TAB 2: BRANCH TREE | SELECTED NODE ==================== */
  if (activeTab === 'branches') {
    const selectedBranch =
      branchNodes.find((n) => n.entry.id === selectedBranchId) ?? branchNodes[branchNodes.length - 1] ?? null;
    const pairedReplies = selectedBranch
      ? entries.filter((e) => e.parent === selectedBranch.entry.id && e.type === 'assistant')
      : [];

    return (
      <div className="sv-fs-body flex-1 min-h-0" data-testid="fs-branches-split">
        <section className="sv-fs-stage sv-scroll border-r" style={{ borderColor: 'var(--sv-border)' }}>
          <div className="flex items-center justify-between gap-2 pb-3">
            <span className="sv-label">{t.causalTree(branchNodes.length)}</span>
            <button type="button" data-testid="lens-fork-btn" className="sv-btn sv-btn-line" onClick={onForkCurrent}>
              <GitBranch size={12} aria-hidden="true" />
              {t.forkCurrent}
            </button>
          </div>

          <ol className="sv-rows m-0 p-0 list-none" aria-label={t.treeAria}>
            {branchNodes.map(({ entry, turnNumber, depth, isForkChild }) => {
              const active = selectedBranch?.entry.id === entry.id;
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedBranchId(entry.id)}
                    data-selected={active ? 'true' : 'false'}
                    aria-current={active ? 'true' : undefined}
                    className="sv-tree-row"
                  >
                    <span className="sv-mark" data-kind="ink" style={{ visibility: active ? 'visible' : 'hidden' }} aria-hidden="true" />
                    <span className="sv-num" style={{ paddingInlineStart: depth > 0 ? 20 : 0, fontWeight: active ? 600 : 400 }}>
                      {isForkChild ? '⑂ ' : ''}
                      {turnNumber > 0 ? `T${String(turnNumber).padStart(2, '0')}` : t.forkPointShort}
                    </span>
                    <span className="truncate" style={{ color: active ? 'var(--sv-ink)' : 'var(--sv-ink-muted)', fontWeight: active ? 600 : 400 }}>
                      {entry.text ?? entry.branch_label ?? t.forkNode}
                    </span>
                    <span className="text-xs text-right truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                      {entry.branch_label ?? ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <p className="m-0 pt-4 text-[12.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
            {t.forkNote}
          </p>
        </section>

        <aside className="sv-scroll px-10 py-7">
          {selectedBranch ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--sv-ink)' }}>
                <span className="sv-num text-[13px]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                  {selectedBranch.turnNumber > 0 ? `T${String(selectedBranch.turnNumber).padStart(2, '0')}` : t.forkPoint}
                  <span style={{ color: 'var(--sv-ink-subtle)', fontWeight: 400 }}> · {selectedBranch.entry.id}</span>
                </span>
                <div className="flex items-center gap-2">
                  <button type="button" className="sv-btn sv-btn-ghost" onClick={() => onForkFromEntry(selectedBranch.entry.id)}>
                    <GitBranch size={12} aria-hidden="true" />
                    {t.forkHere}
                  </button>
                  <button type="button" className="sv-btn sv-btn-ink" onClick={() => onJumpToEntry(selectedBranch.entry)}>
                    {t.jump}
                  </button>
                </div>
              </div>

              <p className="m-0 pt-4 text-[17px] leading-[1.5]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                {selectedBranch.entry.text ?? selectedBranch.entry.branch_label ?? t.forkOrigin}
              </p>

              <div className="sv-rows mt-5">
                {pairedReplies.map((rep) => (
                  <div key={rep.id} className="sv-fact">
                    <span className="sv-mono text-[11.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                      {rep.id}
                    </span>
                    <p className="sv-fact-note whitespace-pre-wrap" style={{ lineHeight: 1.65 }}>
                      {rep.text?.slice(0, 420) ?? t.noText}
                    </p>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="sv-empty">{t.noBranches}</p>
          )}
        </aside>
      </div>
    );
  }

  /* ==================== TAB 3: FIVE SLOTS, ONE TABLE ==================== */
  return (
    <div data-testid="fs-rules-kanban" className="sv-scroll flex-1 min-h-0 px-12 py-8">
      <div className="max-w-[1100px] mx-auto">
        <div className="flex items-baseline justify-between gap-2 pb-4">
          <span className="sv-label">{t.slotsHeading}</span>
          <span className="sv-label" style={{ letterSpacing: 0 }}>
            {t.runConstraints}
          </span>
        </div>

        {KANBAN_SLOTS.map(({ slot, code }) => {
          const name = t.slots[slot];
          const slotRules = rules.filter((r) => r.slot === slot);
          return (
            <section key={slot} data-testid={`kanban-slot-${slot}`} className="sv-slot" aria-label={`${code} ${name}`}>
              <div className="sv-slot-head">
                <span className="sv-num" style={{ color: 'var(--sv-ink-subtle)' }}>
                  {SLOT_SHORT[slot]}
                </span>
                <span className="text-[15px]" style={{ fontWeight: 600 }}>
                  {name}
                </span>
                <span className="sv-mono text-[11.5px] truncate" style={{ color: 'var(--sv-ink-subtle)' }}>
                  {allowedActionsBySlot[slot].map((a) => a.value).join(' · ')}
                </span>
                <button
                  type="button"
                  data-testid={`kanban-add-rule-${slot}`}
                  onClick={() => openKanbanCreate(slot)}
                  className="sv-link inline-flex items-center gap-1 text-[13px]"
                >
                  <Plus size={12} aria-hidden="true" />
                  {t.addRule}
                </button>
              </div>

              {creatingSlot === slot && (
                <form onSubmit={handleSubmitKanbanRule} data-testid="create-rule-form" className="sv-slot-form">
                  <div className="grid grid-cols-1 md:grid-cols-[1fr_220px_1.2fr] gap-x-6 gap-y-2">
                    <div className="sv-form">
                      <label htmlFor="sv-kb-name">{t.fieldName}</label>
                      <input
                        id="sv-kb-name"
                        data-testid="rule-name-input"
                        type="text"
                        value={ruleName}
                        onChange={(e) => setRuleName(e.target.value)}
                        className="sv-input-line"
                        autoFocus
                      />
                    </div>
                    <div className="sv-form">
                      <label htmlFor="sv-kb-action">{t.fieldAction}</label>
                      <select
                        id="sv-kb-action"
                        data-testid="rule-action-select"
                        value={ruleAction}
                        onChange={(e) => setRuleAction(e.target.value as RuleActionKind)}
                        className="sv-input-line"
                      >
                        {allowedActionsBySlot[slot].map((act) => (
                          <option key={act.value} value={act.value}>
                            {act.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sv-form">
                      <label htmlFor="sv-kb-payload">{ruleAction === 'run' ? t.fieldArgv : t.fieldContent}</label>
                      <input
                        id="sv-kb-payload"
                        data-testid={ruleAction === 'run' ? 'rule-argv-input' : 'rule-desc-input'}
                        type="text"
                        value={ruleAction === 'run' ? ruleArgvText : ruleDesc}
                        onChange={(e) => (ruleAction === 'run' ? setRuleArgvText(e.target.value) : setRuleDesc(e.target.value))}
                        placeholder={ruleAction === 'run' ? 'cargo check --quiet' : ''}
                        className={`sv-input-line ${ruleAction === 'run' ? 'sv-mono' : ''}`}
                      />
                    </div>
                  </div>

                  {ruleError && (
                    <p className="sv-zone-alert" role="alert" style={{ marginBlockStart: 12 }}>
                      {ruleError}
                    </p>
                  )}

                  <div className="flex justify-end gap-2 pt-3">
                    <button type="button" className="sv-btn sv-btn-ghost" onClick={() => setCreatingSlot(null)}>
                      {t.cancel}
                    </button>
                    <button type="submit" data-testid="save-rule-submit" className="sv-btn sv-btn-ink">
                      {t.save}
                    </button>
                  </div>
                </form>
              )}

              {slotRules.length === 0 && creatingSlot !== slot ? (
                <p className="sv-slot-empty">{t.slotEmpty}</p>
              ) : (
                slotRules.map((rule) => (
                  <div key={rule.id} className="sv-slot-row" data-enabled={rule.enabled ? 'true' : 'false'}>
                    <span aria-hidden="true" />
                    <span className="truncate" style={{ fontWeight: 600 }}>
                      {rule.name}
                    </span>
                    <span className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                      <span className="sv-mono">{rule.actionKind}</span>
                      {'　'}
                      {rule.argv ? <span className="sv-mono">{rule.argv.join(' ')}</span> : rule.description}
                    </span>
                    <span className="text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
                      {rule.scope === 'global' ? t.scopeGlobal : t.scopeProject}
                    </span>
                    <label className="inline-flex items-center justify-end gap-1.5 cursor-pointer text-xs">
                      <input type="checkbox" checked={rule.enabled} onChange={() => onSaveRule({ ...rule, enabled: !rule.enabled })} />
                      <span style={{ color: 'var(--sv-ink-muted)' }}>{rule.enabled ? t.ruleEnabled : t.ruleDisabled}</span>
                    </label>
                  </div>
                ))
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
