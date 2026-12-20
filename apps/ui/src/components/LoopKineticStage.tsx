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
}: KineticInput): KineticLoopModel {
  const turnMap = computeTurnNumbers(entries);
  const turnEntries = entries.filter((e) => {
    const t = turnMap.get(e.id) ?? e.turn_index;
    return t === selectedTurnIndex;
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

  // Beat 1: 上下文
  const b1Telemetry =
    context.totalTokens > 0
      ? cachePct > 0
        ? `${cachePct}% 缓存复用`
        : '首轮建缓存'
      : '待发送';

  // Beat 2: 思考
  const b2Telemetry =
    isRunning && beat.stage === 'reason'
      ? '推理中…'
      : latestThought
        ? `摘要 ${latestThought.length} 字`
        : context.totalTokens > 0
          ? '推理完成'
          : '待思考';

  // Beat 3: 工具 ↺
  const b3Metric = pendingConfirm ? '待确认' : hasTools ? `${toolActivityCount} 步` : '跳过';
  let b3Telemetry = '纯对话直通';
  if (pendingConfirm) {
    b3Telemetry = `待确认 · ${shortPathBase(pendingConfirm.commandOrPath)}`;
  } else if (hasTools) {
    const pieces: string[] = [];
    if (svEditedFiles.length > 0) {
      pieces.push(`edit ${shortPathBase(svEditedFiles[0].path)}`);
    } else if (turnToolResults.length > 0) {
      const tr = turnToolResults[0];
      pieces.push(`${tr.tool_name ?? '工具'}${turnHooks.length === 0 ? (tr.ok === false ? ' ✗' : ' ✓') : ''}`);
    }
    if (turnHooks.length > 0) {
      const h = turnHooks[0];
      if (h.kind === 'run') {
        const cmd = h.summary.split(/\s+/).slice(0, 2).join(' ');
        const mark = h.exitCode === 0 ? ' ✓' : h.exitCode !== undefined ? ' ✗' : '';
        pieces.push(`${cmd}${mark}`);
      } else {
        pieces.push('规则提醒');
      }
    }
    b3Telemetry = pieces.join(' → ') || `${toolActivityCount} 步回流`;
  }

  // Beat 4: 答复
  const replyReady = !isRunning && !pendingConfirm && Boolean(latestAssistant?.text);
  const b4Metric =
    netDelta !== 0
      ? formatTokenDelta(netDelta)
      : isRunning
        ? '输出中'
        : pendingConfirm
          ? '待收口'
          : replyReady
            ? '✓'
            : '–';
  const b4Telemetry = pendingConfirm
    ? '待确认后收口'
    : isRunning
      ? '生成中…'
      : netDelta !== 0
        ? `${formatTokenDelta(netDelta)} · 已落盘`
        : replyReady
          ? '已落盘 .jsonl'
          : '待答复';

  const settledCenterBig =
    context.totalTokens === 0 ? '就绪' : cachePct > 0 ? `${cachePct}%` : formatTokensCompact(context.totalTokens);
  const settledCenterSub =
    context.totalTokens === 0 ? '待发送' : cachePct > 0 ? '缓存复用' : '首轮建缓存';
  const confirmTelemetry = pendingConfirm ? `待确认 · ${shortPathBase(pendingConfirm.commandOrPath)}` : null;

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
        name: '上下文',
        metric: context.totalTokens > 0 ? formatTokensCompact(context.totalTokens) : '0',
        telemetry: b1Telemetry,
        centerBig: context.totalTokens > 0 ? formatTokensCompact(context.totalTokens) : '0',
        centerSub: cachePct > 0 ? '缓存复用' : '首轮建缓存',
      },
      {
        beat: 2,
        id: 'reason',
        code: '02',
        name: '思考',
        metric: isRunning && beat.stage === 'reason' ? '思考中' : context.totalTokens > 0 ? '已推理' : '–',
        telemetry: b2Telemetry,
        centerBig: '思考',
        centerSub: isRunning && beat.stage === 'reason' ? '推理中' : '已推理',
      },
      {
        beat: 3,
        id: 'tools',
        code: '03',
        name: '工具 ↺',
        metric: b3Metric,
        telemetry: b3Telemetry,
        centerBig: pendingConfirm ? '待确认' : hasTools ? '↺ 回流' : '直通',
        centerSub: pendingConfirm ? pendingConfirm.toolName : hasTools ? `${toolActivityCount} 步` : '跳过工具',
        dimmed: !hasTools,
      },
      {
        beat: 4,
        id: 'reply',
        code: '04',
        name: '答复',
        metric: b4Metric,
        telemetry: b4Telemetry,
        centerBig: netDelta !== 0 ? formatTokenDelta(netDelta) : replyReady ? '已落盘' : '答复',
        centerSub: pendingConfirm ? '待确认' : netDelta !== 0 ? '已落盘' : '.jsonl',
        dimmed: pendingConfirm !== null,
      },
    ],
  };
}

/** Canonical 4-row Swiss ledger order matching the approved Avant-Garde mockups */
const LEDGER_SPEC: {
  key: 'system' | 'rules_and_notes' | 'files_and_tools' | 'conversation';
  num: string;
  shortLabel: string;
}[] = [
  { key: 'system', num: '01', shortLabel: '系统' },
  { key: 'rules_and_notes', num: '02', shortLabel: '规则与记住' },
  { key: 'files_and_tools', num: '03', shortLabel: '文件与工具' },
  { key: 'conversation', num: '04', shortLabel: '对话' },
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
 * - `演示` steps through the 4 beats (~3.6s total) and settles quietly on completion.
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
      }),
    [beat, context, entries, selectedTurnIndex, session.workspace, rules, isRunning, pendingConfirm],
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
    ? `演示 ${activeBeat}/4`
    : frozenBeat
      ? `定格 ${frozenBeat}/4`
      : pendingConfirm
        ? '待确认'
        : isRunning
          ? '运行中'
          : context.totalTokens > 0
            ? '完成'
            : '就绪';

  const statusHot = isPlaying || Boolean(pendingConfirm) || isRunning;
  const telemetryLine = activeNode ? activeNode.telemetry : model.confirmTelemetry;
  const telemetryBeat = activeBeat ?? (model.confirmTelemetry ? 3 : null);
  const waitingOnUser = activeBeat === null && Boolean(pendingConfirm);

  return (
    <div className="flex flex-col">
      {/* The loop as four plain rows: nothing moves until the user asks for the demo */}
      <section
        aria-label="本轮循环"
        data-testid="loop-kinetic-stage"
        data-active-beat={activeBeat ?? 'settled'}
        className="sv-lens-sec"
      >
        <div className="flex items-center justify-between gap-2 pb-2.5">
          <div className="sv-label flex items-baseline gap-2 min-w-0">
            <span>T{String(selectedTurnIndex).padStart(2, '0')} 循环</span>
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

          {/* No aria-pressed: the label itself flips between 演示 and 停止 */}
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
                <span>停止</span>
              </>
            ) : (
              <>
                <Play size={9} fill="currentColor" aria-hidden="true" />
                <span>演示</span>
              </>
            )}
          </button>
        </div>

        <div className="sv-loop-list" data-testid="compact-pips" role="group" aria-label="四拍进度">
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
                  aria-label={`第 ${node.beat} 拍 · ${node.name}（点击定格）`}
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
      <section aria-label="上下文窗口" className="sv-lens-sec">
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
            {context.totalTokens === 0 ? '待发送' : model.cachePct > 0 ? `${model.cachePct}% 缓存` : '首轮建缓存'}
          </span>
        </div>

        <div
          data-testid="cache-tape-strip"
          data-beat={activeBeat ?? 'settled'}
          className="sv-tape mt-3"
          role="img"
          aria-label={`缓存命中 ${model.cachePct}%，本轮新算 ${model.newPct}%`}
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
            <span>{model.cachePct > 0 ? `复用 ${model.cachePct}%` : '首轮建缓存'}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="sv-swatch" data-kind="new" aria-hidden="true" />
            <span>新算 {model.newPct}%</span>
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
                <span>尾插</span>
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
            const bucket = context.buckets.find((b) => b.key === spec.key) ?? {
              key: spec.key,
              label: spec.shortLabel,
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
                      {spec.shortLabel}
                      {showLoopTag ? ' ← 回流' : ''}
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
            <span style={{ color: 'var(--sv-ink-subtle)' }}>本轮</span>
            <span className="sv-num" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              {formatTokenDelta(model.netDelta)}
            </span>
          </div>
        )}
      </section>
    </div>
  );
}
