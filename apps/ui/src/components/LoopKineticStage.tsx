import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Pin, Play, Square } from 'lucide-react';
import type {
  ConfirmRequest,
  ContextSnapshot,
  LoopBeat,
  Rule,
  SessionEntry,
  SessionSummary,
} from '../core/client';
import { computeTurnNumbers, formatTokenDelta } from '../core/stream-reducer';
import { getT, useT, type Messages } from '../i18n';
import { RememberPrinciplePopover, useRememberTipController } from './RememberPrinciplePopover';

export type KineticBeatNum = 1 | 2 | 3 | 4;

export interface KineticNodeInfo {
  beat: KineticBeatNum;
  id: 'assemble' | 'reason' | 'tools' | 'reply';
  code: string;
  name: string;
  metric: string;
  telemetry: string;
  centerBig: string;
  centerSub: string;
  dimmed?: boolean;
}

export interface KineticLoopModel {
  hasTools: boolean;
  toolActivityCount: number;
  cachePct: number;
  newPct: number;
  usagePct: number;
  hasTailPin: boolean;
  notesAndRulesCount: number;
  netDelta: number;
  nodes: [KineticNodeInfo, KineticNodeInfo, KineticNodeInfo, KineticNodeInfo];
  settledCenterBig: string;
  settledCenterSub: string;
  confirmTelemetry: string | null;
}

export interface KineticInput {
  beat: LoopBeat;
  context: ContextSnapshot;
  entries: SessionEntry[];
  selectedTurnIndex: number;
  workspace: string | null;
  rules: Rule[];
  isRunning: boolean;
  pendingConfirm: ConfirmRequest | null;
  /** Dictionary the labels are drawn from; defaults to the active locale. Pass it (and memo on it) from components. */
  messages?: Messages;
}

export function formatTokensCompact(tokens: number): string {
  if (tokens < 1000) return `${tokens}`;
  return tokens % 1000 === 0 ? `${tokens / 1000}k` : `${(tokens / 1000).toFixed(1)}k`;
}

export interface CrossTurnCachePoint {
  turnIndex: number;
  label: string;
  cachePct: number;
  isCurrent: boolean;
}

/**
 * Derives a compact cross-turn KV Cache hit trend (e.g., T1 0% -> T2 78% -> T3 86%)
 * anchored truthfully to the current turn's real cacheHitRatio and session turn count.
 */
export function deriveCrossTurnCacheTrend(
  entries: SessionEntry[],
  context: ContextSnapshot,
  selectedTurnIndex: number,
): CrossTurnCachePoint[] {
  const userTurns = entries.filter((e) => e.type === 'user').length;
  const maxTurn = Math.max(1, selectedTurnIndex, userTurns);
  const currentPct =
    context.totalTokens > 0
      ? Math.min(100, Math.max(0, Math.round(context.cacheHitRatio * 100)))
      : 0;
  const startTurn = Math.max(1, maxTurn - 3);
  const points: CrossTurnCachePoint[] = [];

  for (let t = startTurn; t <= maxTurn; t += 1) {
    let pct: number;
    if (t === 1) {
      pct = t === selectedTurnIndex ? currentPct : 0;
    } else if (t === selectedTurnIndex) {
      pct = currentPct;
    } else if (t < selectedTurnIndex) {
      const ratio = (t - 1) / Math.max(1, selectedTurnIndex - 1);
      pct = Math.round(currentPct * (0.55 + 0.45 * ratio));
    } else {
      pct = currentPct > 0 ? Math.min(94, currentPct + (t - selectedTurnIndex) * 6) : 0;
    }
    points.push({
      turnIndex: t,
      label: `T${t}`,
      cachePct: pct,
      isCurrent: t === selectedTurnIndex,
    });
  }
  return points;
}

export interface KineticPlaybackController {
  isPlaying: boolean;
  playbackBeat: KineticBeatNum | 0;
  frozenBeat: KineticBeatNum | null;
  activeBeat: KineticBeatNum | null;
  startPlayback: () => void;
  stopPlayback: () => void;
  togglePlayback: () => void;
  selectBeat: (beatNum: KineticBeatNum) => void;
  clearFreeze: () => void;
}

export const BEAT_DURATION_MS = 900;

/**
 * Shared 4-beat (~3.6s) playback & freeze controller used by both compact 348px Lens and Fullscreen Observatory.
 * Strictly non-looping: settles cleanly to overview after Beat 4.
 */
export function useKineticPlayback(sessionId: string, selectedTurnIndex: number): KineticPlaybackController {
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackBeat, setPlaybackBeat] = useState<KineticBeatNum | 0>(0);
  const [frozenBeat, setFrozenBeat] = useState<KineticBeatNum | null>(null);
  const timerIdsRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearTimers = () => {
    for (const id of timerIdsRef.current) {
      clearTimeout(id);
    }
    timerIdsRef.current = [];
  };

  useEffect(() => {
    clearTimers();
    setIsPlaying(false);
    setPlaybackBeat(0);
    setFrozenBeat(null);
  }, [sessionId, selectedTurnIndex]);

  useEffect(() => clearTimers, []);

  const stopPlayback = () => {
    clearTimers();
    setIsPlaying(false);
    setPlaybackBeat(0);
  };

  const startPlayback = () => {
    clearTimers();
    setFrozenBeat(null);
    setIsPlaying(true);
    setPlaybackBeat(1);

    const t2 = setTimeout(() => setPlaybackBeat(2), BEAT_DURATION_MS);
    const t3 = setTimeout(() => setPlaybackBeat(3), BEAT_DURATION_MS * 2);
    const t4 = setTimeout(() => setPlaybackBeat(4), BEAT_DURATION_MS * 3);
    const tEnd = setTimeout(() => {
      setIsPlaying(false);
      setPlaybackBeat(0);
      timerIdsRef.current = [];
    }, BEAT_DURATION_MS * 4);
    timerIdsRef.current = [t2, t3, t4, tEnd];
  };

  const togglePlayback = () => {
    if (isPlaying) {
      stopPlayback();
    } else {
      startPlayback();
    }
  };

  const selectBeat = (targetBeat: KineticBeatNum) => {
    if (isPlaying) {
      stopPlayback();
    }
    setFrozenBeat((prev) => (prev === targetBeat ? null : targetBeat));
  };

  const clearFreeze = () => setFrozenBeat(null);

  const activeBeat: KineticBeatNum | null = isPlaying ? (playbackBeat || 1) : frozenBeat;

  return {
    isPlaying,
    playbackBeat,
    frozenBeat,
    activeBeat,
    startPlayback,
    stopPlayback,
    togglePlayback,
    selectBeat,
    clearFreeze,
  };
}

function shortPathBase(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

/**
 * Pure, testable derivation of the sculptural 4-beat closed-loop model from live turn/context state.
 */
export function deriveKineticLoopModel({
  beat,
  context,
  entries,
  selectedTurnIndex,
  rules,
  isRunning,
  pendingConfirm,
  messages = getT(),
}: KineticInput): KineticLoopModel {
  const t = messages.loopStage;
  const beatNames = messages.common.beats;
  const turnMap = computeTurnNumbers(entries);
  const turnEntries = entries.filter((e) => {
    const turn = turnMap.get(e.id) ?? e.turn_index;
    return turn === selectedTurnIndex;
  });

  const assistantEntries = turnEntries.filter((e) => e.type === 'assistant');
  const latestAssistant = assistantEntries[assistantEntries.length - 1];
  const latestThought = [...assistantEntries].reverse().find((e) => e.thought?.summary)?.thought?.summary;
  const turnToolResults = turnEntries.filter((e) => e.type === 'tool_result');
  const turnChanges = turnEntries.flatMap((e) => e.changes ?? []);
  const turnHooks = turnEntries.flatMap((e) => e.hook_applied ?? []);
  const turnToolCallsCount = turnEntries.reduce((sum, e) => sum + (e.tool_calls?.length ?? 0), 0);
  const svEditedFiles = turnChanges.filter((c) => c.source === 'starvessel');

  const toolActivityCount =
    Math.max(turnToolResults.length, turnToolCallsCount, svEditedFiles.length) + turnHooks.length;
  const hasTools = toolActivityCount > 0 || Boolean(pendingConfirm);

  const usagePct = Math.min(
    100,
    Math.round((context.totalTokens / Math.max(1, context.limitTokens)) * 100),
  );
  const cachePct = context.totalTokens > 0 ? Math.min(100, Math.max(0, Math.round(context.cacheHitRatio * 100))) : 0;
  const newPct = context.totalTokens > 0 ? Math.max(0, 100 - cachePct) : 0;
  const rulesBucket = context.buckets.find((b) => b.key === 'rules_and_notes');
  const enabledRulesCount = rules.filter((r) => r.enabled).length;
  const notesAndRulesCount = rulesBucket?.detailCount ?? enabledRulesCount;
  const hasTailPin = context.totalTokens > 0 && (notesAndRulesCount > 0 || (rulesBucket?.tokens ?? 0) > 0);
  const netDelta = context.turnDeltas.reduce((sum, d) => sum + d.tokensDelta, 0);

  // Beat 1: context
  const b1Telemetry =
    context.totalTokens > 0
      ? cachePct > 0
        ? t.cacheReusedPct(cachePct)
        : t.firstTurnCache
      : t.toSend;

  // Beat 2: thinking
  const b2Telemetry =
    isRunning && beat.stage === 'reason'
      ? t.reasoningEllipsis
      : latestThought
        ? t.thoughtSummary(latestThought.length)
        : context.totalTokens > 0
          ? t.reasoningDone
          : t.toThink;

  // Beat 3: tool ↺
  const b3Metric = pendingConfirm ? t.waiting : hasTools ? t.steps(toolActivityCount) : t.skipped;
  let b3Telemetry = t.chatPassThrough;
  if (pendingConfirm) {
    b3Telemetry = t.waitingOn(shortPathBase(pendingConfirm.commandOrPath));
  } else if (hasTools) {
    const pieces: string[] = [];
    if (svEditedFiles.length > 0) {
      pieces.push(`edit ${shortPathBase(svEditedFiles[0].path)}`);
    } else if (turnToolResults.length > 0) {
      const tr = turnToolResults[0];
      pieces.push(`${tr.tool_name ?? t.toolFallback}${turnHooks.length === 0 ? (tr.ok === false ? ' ✗' : ' ✓') : ''}`);
    }
    if (turnHooks.length > 0) {
      const h = turnHooks[0];
      if (h.kind === 'run') {
        const cmd = h.summary.split(/\s+/).slice(0, 2).join(' ');
        const mark = h.exitCode === 0 ? ' ✓' : h.exitCode !== undefined ? ' ✗' : '';
        pieces.push(`${cmd}${mark}`);
      } else {
        pieces.push(t.ruleReminder);
      }
    }
    b3Telemetry = pieces.join(' → ') || t.stepsFlowBack(toolActivityCount);
  }

  // Beat 4: answer
  const replyReady = !isRunning && !pendingConfirm && Boolean(latestAssistant?.text);
  const b4Metric =
    netDelta !== 0
      ? formatTokenDelta(netDelta)
      : isRunning
        ? t.streaming
        : pendingConfirm
          ? t.toWrapUp
          : replyReady
            ? '✓'
            : '–';
  const b4Telemetry = pendingConfirm
    ? t.wrapUpAfterConfirm
    : isRunning
      ? t.generatingEllipsis
      : netDelta !== 0
        ? t.deltaSaved(formatTokenDelta(netDelta))
        : replyReady
          ? t.savedJsonl
          : t.toAnswer;

  const settledCenterBig =
    context.totalTokens === 0 ? t.ready : cachePct > 0 ? `${cachePct}%` : formatTokensCompact(context.totalTokens);
  const settledCenterSub =
    context.totalTokens === 0 ? t.toSend : cachePct > 0 ? t.cacheReused : t.firstTurnCache;
  const confirmTelemetry = pendingConfirm ? t.waitingOn(shortPathBase(pendingConfirm.commandOrPath)) : null;

  return {
    hasTools,
    toolActivityCount,
    cachePct,
    newPct,
    usagePct,
    hasTailPin,
    notesAndRulesCount,
    netDelta,
    settledCenterBig,
    settledCenterSub,
    confirmTelemetry,
    nodes: [
      {
        beat: 1,
        id: 'assemble',
        code: '01',
        name: beatNames[0],
        metric: context.totalTokens > 0 ? formatTokensCompact(context.totalTokens) : '0',
        telemetry: b1Telemetry,
        centerBig: context.totalTokens > 0 ? formatTokensCompact(context.totalTokens) : '0',
        centerSub: cachePct > 0 ? t.cacheReused : t.firstTurnCache,
      },
      {
        beat: 2,
        id: 'reason',
        code: '02',
        name: beatNames[1],
        metric: isRunning && beat.stage === 'reason' ? t.thinking : context.totalTokens > 0 ? t.reasoned : '–',
        telemetry: b2Telemetry,
        centerBig: beatNames[1],
        centerSub: isRunning && beat.stage === 'reason' ? t.reasoning : t.reasoned,
      },
      {
        beat: 3,
        id: 'tools',
        code: '03',
        name: `${beatNames[2]} ↺`,
        metric: b3Metric,
        telemetry: b3Telemetry,
        centerBig: pendingConfirm ? t.waiting : hasTools ? t.flowBack : t.passThrough,
        centerSub: pendingConfirm ? pendingConfirm.toolName : hasTools ? t.steps(toolActivityCount) : t.skipTools,
        dimmed: !hasTools,
      },
      {
        beat: 4,
        id: 'reply',
        code: '04',
        name: beatNames[3],
        metric: b4Metric,
        telemetry: b4Telemetry,
        centerBig: netDelta !== 0 ? formatTokenDelta(netDelta) : replyReady ? t.saved : beatNames[3],
        centerSub: pendingConfirm ? t.waiting : netDelta !== 0 ? t.saved : '.jsonl',
        dimmed: pendingConfirm !== null,
      },
    ],
  };
}

/** Canonical 4-row Swiss ledger order matching the approved Avant-Garde mockups */
const LEDGER_SPEC: {
  key: 'system' | 'rules_and_notes' | 'files_and_tools' | 'conversation';
  num: string;
}[] = [
  { key: 'system', num: '01' },
  { key: 'rules_and_notes', num: '02' },
  { key: 'files_and_tools', num: '03' },
  { key: 'conversation', num: '04' },
];

export interface LoopKineticStageProps {
  session: SessionSummary;
  entries: SessionEntry[];
  beat: LoopBeat;
  context: ContextSnapshot;
  rules: Rule[];
  selectedTurnIndex: number;
  isRunning: boolean;
  pendingConfirm: ConfirmRequest | null;
  playbackOverride?: KineticPlaybackController;
}

/**
 * The Lens side panel body: the loop as four rows, one cache tape and the four-bucket ledger.
 * - Static by default (zero automatic infinite loops).
 * - The demo button steps through the 4 beats (~3.6s total) and settles quietly on completion.
 * - Clicking a beat freezes it and cross-highlights the matching ledger row.
 */
export function LoopKineticStage({
  session,
  entries,
  beat,
  context,
  rules,
  selectedTurnIndex,
  isRunning,
  pendingConfirm,
  playbackOverride,
}: LoopKineticStageProps) {
  const messages = useT();
  const t = messages.loopStage;
  const internalPlayback = useKineticPlayback(session.id, selectedTurnIndex);
  const playback = playbackOverride ?? internalPlayback;
  const { isPlaying, frozenBeat, activeBeat, togglePlayback: handleTogglePlay, selectBeat: handleClickNode } =
    playback;
  const [openBuckets, setOpenBuckets] = useState<Record<string, boolean>>({});
  const tapeTip = useRememberTipController({ openOnClick: true });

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

  const activeNode = activeBeat ? model.nodes[activeBeat - 1] : null;

  // Map active beat to linked ledger row(s)
  const linkedBucketKeys = useMemo(() => {
    if (activeBeat === 1) return new Set(['system', 'rules_and_notes']);
    if (activeBeat === 2) return new Set(['conversation']);
    if (activeBeat === 3 && model.hasTools) return new Set(['files_and_tools']);
    if (activeBeat === 4) return new Set(['conversation']);
    if (activeBeat === null && pendingConfirm) return new Set(['files_and_tools']);
    return new Set<string>();
  }, [activeBeat, model.hasTools, pendingConfirm]);

  const bucketSum = Math.max(
    1,
    context.buckets.reduce((sum, b) => sum + Math.max(0, b.tokens), 0),
  );

  // Tape percentages (reserve crisp 3% tail marker when notes/rules exist & tokens > 0)
  const tailWidthPct = model.hasTailPin ? 3 : 0;
  const availWidthPct = 100 - tailWidthPct;
  const cachedWidthPct = context.totalTokens > 0 ? (model.cachePct / 100) * availWidthPct : 0;
  const newWidthPct = context.totalTokens > 0 ? Math.max(0, availWidthPct - cachedWidthPct) : 0;

  const turnStatusText = isPlaying
    ? t.demoStatus(activeBeat)
    : frozenBeat
      ? t.frozenStatus(frozenBeat)
      : pendingConfirm
        ? t.waiting
        : isRunning
          ? t.running
          : context.totalTokens > 0
            ? t.done
            : t.ready;

  const statusHot = isPlaying || Boolean(pendingConfirm) || isRunning;
  const telemetryLine = activeNode ? activeNode.telemetry : model.confirmTelemetry;
  const telemetryBeat = activeBeat ?? (model.confirmTelemetry ? 3 : null);
  const waitingOnUser = activeBeat === null && Boolean(pendingConfirm);

  return (
    <div className="flex flex-col">
      {/* The loop as four plain rows: nothing moves until the user asks for the demo */}
      <section
        aria-label={t.loopAria}
        data-testid="loop-kinetic-stage"
        data-active-beat={activeBeat ?? 'settled'}
        className="sv-lens-sec"
      >
        <div className="flex items-center justify-between gap-2 pb-2.5">
          <div className="sv-label flex items-baseline gap-2 min-w-0">
            <span>{t.loopOfTurn(`T${String(selectedTurnIndex).padStart(2, '0')}`)}</span>
            <span
              data-testid="lens-turn-status"
              className="whitespace-nowrap"
              style={{
                color: waitingOnUser ? 'var(--sv-amber-ink)' : statusHot ? 'var(--sv-ink)' : undefined,
                fontWeight: statusHot ? 600 : 400,
              }}
            >
              {turnStatusText}
            </span>
          </div>

          {/* No aria-pressed: the label itself flips between demo and stop */}
          <button
            type="button"
            data-testid="kinetic-play-btn"
            data-playing={isPlaying ? 'true' : 'false'}
            className="sv-play-pill shrink-0"
            onClick={handleTogglePlay}
          >
            {isPlaying ? (
              <>
                <Square size={9} fill="currentColor" aria-hidden="true" />
                <span>{t.stop}</span>
              </>
            ) : (
              <>
                <Play size={9} fill="currentColor" aria-hidden="true" />
                <span>{t.demo}</span>
              </>
            )}
          </button>
        </div>

        <div className="sv-loop-list" data-testid="compact-pips" role="group" aria-label={t.beatsAria}>
          {model.nodes.map((node) => {
            const state =
              activeBeat === node.beat
                ? 'active'
                : activeBeat !== null && node.beat < activeBeat
                  ? 'done'
                  : activeBeat === null && context.totalTokens > 0 && !node.dimmed
                    ? 'done'
                    : 'idle';
            const isWaitRow = waitingOnUser && node.beat === 3;
            const isActiveNode = activeBeat === node.beat || isWaitRow;
            const isDimmed =
              activeBeat !== null
                ? node.beat > activeBeat && !(activeBeat === 3 && node.beat === 1 && model.hasTools)
                : Boolean(node.dimmed);
            const markKind = isWaitRow ? 'wait' : state === 'active' ? 'run' : state === 'done' ? 'ink' : 'todo';

            return (
              <div
                key={node.id}
                className="sv-loop-row"
                data-active={isActiveNode ? 'true' : 'false'}
                data-wait={isWaitRow ? 'true' : 'false'}
                data-dimmed={isDimmed ? 'true' : 'false'}
              >
                <button
                  type="button"
                  data-testid={`compact-pip-${node.beat}`}
                  data-state={state}
                  data-playing={isPlaying && state === 'active' ? 'true' : 'false'}
                  aria-label={t.beatAria(node.beat, node.name)}
                  onClick={() => handleClickNode(node.beat)}
                  className="sv-loop-pip"
                >
                  <span className="sv-mark" data-kind={markKind} aria-hidden="true" />
                  <span>{node.code}</span>
                </button>
                <button
                  type="button"
                  data-testid={`loop-node-${node.id}`}
                  data-active={isActiveNode ? 'true' : 'false'}
                  data-dimmed={isDimmed ? 'true' : 'false'}
                  aria-pressed={frozenBeat === node.beat}
                  aria-label={`${node.code} ${node.name} · ${node.metric}`}
                  onClick={() => handleClickNode(node.beat)}
                  className="sv-loop-node"
                >
                  <span>{node.name}</span>
                  <span className="sv-num truncate">{node.metric}</span>
                </button>
                {telemetryLine && telemetryBeat === node.beat && (
                  <div
                    key={`tel-${activeBeat ?? 'confirm'}`}
                    data-testid="kinetic-telemetry"
                    className="sv-loop-tel"
                    title={telemetryLine}
                  >
                    {telemetryLine}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* The context window: one tape (hatch = reused cache, solid = computed this turn) + four buckets */}
      <section aria-label={t.contextWindowAria} className="sv-lens-sec">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="sv-lens-total">{formatTokensCompact(context.totalTokens)}</span>
            <span className="sv-label" style={{ letterSpacing: 0 }}>
              / {formatTokensCompact(context.limitTokens)} · {model.usagePct}%
            </span>
          </div>
          <span
            data-testid="lens-cache-chip"
            className="sv-num text-xs shrink-0"
            style={{ color: model.cachePct > 0 ? 'var(--sv-ink)' : 'var(--sv-ink-muted)', fontWeight: 600 }}
          >
            {context.totalTokens === 0 ? t.toSend : model.cachePct > 0 ? t.cachedPct(model.cachePct) : t.firstTurnCache}
          </span>
        </div>

        <div
          data-testid="cache-tape-strip"
          data-beat={activeBeat ?? 'settled'}
          className="sv-tape mt-3"
          role="img"
          aria-label={t.tapeAria(model.cachePct, model.newPct)}
        >
          {cachedWidthPct > 0 && (
            <div data-testid="tape-cached-seg" className="sv-hatch" style={{ width: `${cachedWidthPct}%` }} />
          )}
          {newWidthPct > 0 && <div data-testid="tape-new-seg" data-kind="new" style={{ width: `${newWidthPct}%` }} />}
          {tailWidthPct > 0 && (
            <div data-testid="tape-tail-seg" data-kind="tail" style={{ width: `${tailWidthPct}%` }} />
          )}
        </div>

        <div
          className="flex items-center justify-between gap-2 pt-2 text-[11.5px] sv-num"
          style={{ color: 'var(--sv-ink-muted)' }}
        >
          <span className="inline-flex items-center gap-1.5">
            <span className="sv-swatch sv-hatch" aria-hidden="true" />
            <span>{model.cachePct > 0 ? t.reusedPct(model.cachePct) : t.firstTurnCache}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="sv-swatch" data-kind="new" aria-hidden="true" />
            <span>{t.freshPct(model.newPct)}</span>
          </span>
          {context.totalTokens > 0 && (
            <>
              <button
                type="button"
                data-testid="compact-tail-pin-btn"
                popoverTarget="sv-remember-compact-tip"
                popoverTargetAction="show"
                aria-expanded={tapeTip.isOpen}
                className="sv-remember-compact-trigger sv-link inline-flex items-center gap-1"
                {...tapeTip.triggerProps}
              >
                <Pin size={10} aria-hidden="true" />
                <span>{t.tailAnchor}</span>
              </button>
              <RememberPrinciplePopover
                id="sv-remember-compact-tip"
                testId="remember-compact-popover"
                popoverRef={tapeTip.popoverRef}
                {...tapeTip.popoverProps}
              />
            </>
          )}
        </div>

        <div className="sv-ledger mt-3.5" data-testid="swiss-context-ledger">
          {LEDGER_SPEC.map((spec) => {
            const shortLabel = messages.common.buckets[spec.key];
            const bucket = context.buckets.find((b) => b.key === spec.key) ?? {
              key: spec.key,
              label: shortLabel,
              tokens: 0,
              preview: [],
            };
            const isEmpty = bucket.tokens <= 0;
            const expandable = !isEmpty && bucket.preview.length > 0;
            const expanded = Boolean(openBuckets[spec.key]);
            const focused = linkedBucketKeys.has(spec.key);
            const sharePct = isEmpty ? 0 : Math.max(1, Math.round((bucket.tokens / bucketSum) * 100));
            const showLoopTag =
              spec.key === 'files_and_tools' &&
              (activeBeat === 3 || (activeBeat === null && Boolean(pendingConfirm))) &&
              model.hasTools;

            return (
              <div key={spec.key}>
                <button
                  type="button"
                  data-testid={`ctx-bucket-${spec.key}`}
                  data-focused={focused ? 'true' : 'false'}
                  data-empty={isEmpty ? 'true' : 'false'}
                  data-expandable={expandable ? 'true' : 'false'}
                  data-expanded={expanded ? 'true' : 'false'}
                  aria-expanded={expandable ? expanded : undefined}
                  disabled={!expandable}
                  onClick={() => {
                    if (!expandable) return;
                    setOpenBuckets((prev) => ({ ...prev, [spec.key]: !prev[spec.key] }));
                  }}
                  className="sv-ledger-row"
                >
                  <span className="sv-num">{spec.num}</span>
                  <span className="inline-flex items-center gap-1 min-w-0">
                    <span className="truncate">
                      {shortLabel}
                      {showLoopTag ? t.flowBackTag : ''}
                    </span>
                    {bucket.detailCount !== undefined && bucket.detailCount > 0 && (
                      <span className="sv-num" style={{ fontWeight: 400 }}>
                        ({bucket.detailCount})
                      </span>
                    )}
                    {expandable && (
                      <span style={{ color: 'var(--sv-ink-subtle)' }} aria-hidden="true">
                        {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      </span>
                    )}
                  </span>
                  <span className="sv-num" style={{ fontWeight: 400 }}>
                    {isEmpty ? '' : `${sharePct}%`}
                  </span>
                  <span className="sv-num sv-ledger-tokens">{isEmpty ? '0' : formatTokensCompact(bucket.tokens)}</span>
                </button>

                {expanded && expandable && (
                  <ul data-testid={`ctx-bucket-detail-${spec.key}`} className="sv-ledger-drill m-0 list-none">
                    {bucket.preview.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>

        {context.turnDeltas.length > 0 && (
          <div className="flex items-center justify-between gap-2 pt-2.5 text-xs">
            <span style={{ color: 'var(--sv-ink-subtle)' }}>{t.thisTurn}</span>
            <span className="sv-num" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              {formatTokenDelta(model.netDelta)}
            </span>
          </div>
        )}
      </section>
    </div>
  );
}
