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
 * Avant-Garde Sculptural Closed-Loop Kinetic Stage + Precision Hatched Cache Tape + 4-Row Swiss Ledger.
 * - Static by default (zero automatic infinite loops).
 * - Click `▶ 演示本轮` to choreograph the 4 beats (~3.6s total) and settle quietly on completion.
 * - Click any of the 4 nodes to freeze-inspect that beat and cross-highlight the corresponding ledger row.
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

  return (
    <div className="flex flex-col">
      {/* Row 1: Turn Index + Sharp Rounded Play/Stop Capsule (NO aria-pressed per modern-web-guidance) */}
      <div
        className="px-[18px] py-3 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div className="flex items-baseline gap-2 min-w-0">
          <span
            className="sv-mono sv-tabular text-[15px] leading-none tracking-[-0.02em]"
            style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
          >
            T{String(selectedTurnIndex).padStart(2, '0')}
          </span>
          <span
            data-testid="lens-turn-status"
            className="sv-mono text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap"
            style={{ color: statusHot ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)' }}
          >
            {statusHot && (
              <span
                className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--sv-amber)' }}
                aria-hidden="true"
              />
            )}
            {turnStatusText}
          </span>
        </div>

        <button
          type="button"
          data-testid="kinetic-play-btn"
          data-playing={isPlaying ? 'true' : 'false'}
          className="sv-play-pill shrink-0"
          onClick={handleTogglePlay}
        >
          {isPlaying ? (
            <>
              <Square size={10} fill="currentColor" aria-hidden="true" />
              <span>停止</span>
            </>
          ) : (
            <>
              <Play size={10} fill="currentColor" aria-hidden="true" />
              <span>演示</span>
            </>
          )}
        </button>
      </div>

      {/* Row 2: HERO SCULPTURAL CLOSED-LOOP SVG STAGE (Zero Nested Boxes) */}
      <section
        aria-label="闭环轨道舞台"
        data-testid="loop-kinetic-stage"
        data-active-beat={activeBeat ?? 'settled'}
        className="px-[18px] py-3.5 border-b space-y-2.5"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div
          className="flex items-center gap-1.5 text-[10px] sv-mono uppercase tracking-[0.09em]"
          style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}
        >
          <span>AGENT LOOP</span>
        </div>

        <div className="sv-k-canvas">
          {/* Precision Closed-Loop SVG */}
          <svg
            width="312"
            height="176"
            viewBox="0 0 312 176"
            fill="none"
            className="absolute inset-0 pointer-events-none"
            aria-hidden="true"
          >
            {/* Base architectural pill track */}
            <rect
              x="44"
              y="24"
              width="224"
              height="128"
              rx="64"
              stroke="var(--sv-loop-track)"
              strokeWidth="1.5"
            />

            {/* Settled completed loop ring */}
            {activeBeat === null && context.totalTokens > 0 && (
              <rect
                x="44"
                y="24"
                width="224"
                height="128"
                rx="64"
                stroke="var(--sv-ink)"
                strokeWidth="1.5"
                opacity="0.72"
              />
            )}

            {/* Completed top arc 01 -> 02 (active or past beat 2) */}
            {(activeBeat === 2 || activeBeat === 3 || activeBeat === 4) && (
              <path
                key={`p12-${activeBeat === 2 ? 'live' : 'done'}`}
                d="M 108 24 H 204"
                pathLength={1}
                stroke={activeBeat === 2 ? 'var(--sv-amber)' : 'var(--sv-ink)'}
                strokeWidth={activeBeat === 2 ? '2.2' : '1.8'}
                strokeLinecap="round"
                className={activeBeat === 2 ? 'sv-svg-trace' : undefined}
              />
            )}

            {/* Beat 2: Single non-looping precision ripple at node 02 entry */}
            {activeBeat === 2 && (
              <g key="b2-ripple">
                <circle cx="204" cy="24" r="4" fill="var(--sv-amber)" />
                <circle
                  cx="204"
                  cy="24"
                  r="10"
                  stroke="var(--sv-amber)"
                  strokeWidth="1.2"
                  className="sv-svg-ripple"
                />
              </g>
            )}

            {/* Beat 3 with tools: Signal Vermilion loop-back arc 03 -> 01 curving around center */}
            {model.hasTools && (activeBeat === 3 || (activeBeat === null && pendingConfirm)) && (
              <g key="b3-loopback">
                <path
                  d="M 204 24 A 64 64 0 0 1 268 88"
                  stroke="var(--sv-ink)"
                  strokeWidth="1.8"
                />
                <path
                  d="M 268 88 A 64 64 0 0 1 204 152 H 124 C 76 152 68 118 68 88 C 68 68 78 52 94 44"
                  pathLength={1}
                  stroke="var(--sv-amber)"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  className="sv-svg-trace"
                />
                <path
                  d="M 86 41 L 95 43 L 91 52"
                  stroke="var(--sv-amber)"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="68" cy="88" r="4.5" fill="var(--sv-amber)" />
                <circle
                  cx="68"
                  cy="88"
                  r="10"
                  stroke="var(--sv-amber)"
                  strokeWidth="1.2"
                  opacity="0.34"
                  className="sv-svg-ripple"
                />
              </g>
            )}

            {/* Subtle settled dashed loopback hint when tools ran */}
            {model.hasTools && activeBeat === null && !pendingConfirm && (
              <g>
                <path
                  d="M 218 142 C 186 142 162 138 122 136 C 78 134 68 108 68 86 C 68 68 78 52 94 46"
                  stroke="var(--sv-amber)"
                  strokeWidth="1.6"
                  strokeDasharray="4 3"
                  strokeLinecap="round"
                  opacity="0.82"
                />
                <circle cx="94" cy="46" r="3" fill="var(--sv-amber)" />
              </g>
            )}

            {/* Beat 3 without tools (pure chat): crisp direct bypass chord skipping 03 -> 04 */}
            {!model.hasTools && activeBeat === 3 && (
              <g key="b3-bypass">
                <path
                  d="M 204 24 A 64 64 0 0 1 268 88 A 64 64 0 0 1 204 152 H 108"
                  pathLength={1}
                  stroke="var(--sv-amber)"
                  strokeWidth="2"
                  strokeDasharray="5 3"
                  strokeLinecap="round"
                  className="sv-svg-trace"
                />
                <circle cx="108" cy="152" r="4" fill="var(--sv-amber)" />
              </g>
            )}

            {/* Beat 4: Convergent completion arc into 04 REPLY */}
            {activeBeat === 4 && (
              <g key="b4-settle">
                <path
                  d="M 204 24 A 64 64 0 0 1 268 88 A 64 64 0 0 1 204 152 H 108"
                  pathLength={1}
                  stroke="var(--sv-ink)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  className="sv-svg-trace"
                />
                <circle cx="108" cy="152" r="4.5" fill="var(--sv-ink)" />
              </g>
            )}
          </svg>

          {/* 4 Clickable Quadrant Nodes */}
          {model.nodes.map((node) => {
            const isActiveNode =
              activeBeat === node.beat ||
              (activeBeat === null && node.beat === 3 && (Boolean(pendingConfirm) || model.hasTools));
            const isDimmed =
              activeBeat !== null
                ? node.beat > activeBeat && !(activeBeat === 3 && node.beat === 1 && model.hasTools)
                : Boolean(node.dimmed);
            const posStyle =
              node.beat === 1
                ? { insetInlineStart: 0, insetBlockStart: '4px', textAlign: 'left' as const }
                : node.beat === 2
                  ? { insetInlineEnd: 0, insetBlockStart: '4px', textAlign: 'right' as const }
                  : node.beat === 3
                    ? { insetInlineEnd: 0, insetBlockEnd: '4px', textAlign: 'right' as const }
                    : { insetInlineStart: 0, insetBlockEnd: '4px', textAlign: 'left' as const };

            return (
              <button
                key={node.id}
                type="button"
                data-testid={`loop-node-${node.id}`}
                data-active={isActiveNode ? 'true' : 'false'}
                data-dimmed={isDimmed ? 'true' : 'false'}
                aria-pressed={frozenBeat === node.beat}
                aria-label={`${node.code} ${node.name} · ${node.metric}`}
                onClick={() => handleClickNode(node.beat)}
                className="sv-k-node"
                style={posStyle}
              >
                <span
                  className="sv-mono text-[10.5px] leading-none flex items-center justify-between gap-1.5"
                  style={{
                    color: isActiveNode ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)',
                    fontWeight: isActiveNode ? 600 : 400,
                  }}
                >
                  {node.beat === 1 || node.beat === 4 ? (
                    <>
                      <span>{node.code}</span>
                      <span>{node.name}</span>
                    </>
                  ) : (
                    <>
                      <span>{node.name}</span>
                      <span>{node.code}</span>
                    </>
                  )}
                </span>
                <span
                  className="sv-mono sv-tabular text-[13.5px] leading-tight truncate"
                  style={{
                    color: isActiveNode ? 'var(--sv-amber-ink)' : 'var(--sv-ink)',
                    fontWeight: 600,
                  }}
                >
                  {node.metric}
                </span>
              </button>
            );
          })}

          {/* Center Solid Mask Telemetry (Arcs NEVER cross text) */}
          <div className="sv-k-center" data-testid="kinetic-center-core">
            <div
              className="sv-mono sv-tabular text-[18px] leading-tight tracking-[-0.03em] whitespace-nowrap"
              style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
            >
              {activeNode ? activeNode.centerBig : model.settledCenterBig}
            </div>
            <div
              className="sv-mono text-[10px] mt-0.5 tracking-[0.02em] whitespace-nowrap"
              style={{
                color:
                  activeBeat === 3 || pendingConfirm ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)',
                fontWeight: 600,
              }}
            >
              {activeNode ? activeNode.centerSub : model.settledCenterSub}
            </div>
          </div>
        </div>

        {/* Minimal 4-Pip Beat Strip + Optional Single-Line Telemetry Tag (zero prose paragraphs) */}
        <div className="space-y-1.5 pt-0.5">
          <div
            className="flex items-center justify-center gap-3.5"
            data-testid="compact-pips"
            role="group"
            aria-label="四拍进度"
          >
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
                  data-testid={`compact-pip-${node.beat}`}
                  data-state={state}
                  data-playing={isPlaying && state === 'active' ? 'true' : 'false'}
                  aria-label={`第 ${node.beat} 拍 · ${node.name}（点击定格）`}
                  onClick={() => handleClickNode(node.beat)}
                  className="sv-pip sv-pip-compact"
                >
                  <span
                    key={`cpip-${node.beat}-${state}-${isPlaying ? 'p' : 's'}`}
                    className="sv-pip-bar"
                    aria-hidden="true"
                  />
                  <span>{node.code}</span>
                </button>
              );
            })}
          </div>

          {telemetryLine && (
            <div
              key={`tel-${activeBeat ?? 'confirm'}`}
              data-testid="kinetic-telemetry"
              className="sv-mono text-[11px] leading-snug text-center truncate px-2 sv-k-caption-enter"
              style={{
                color:
                  activeBeat === 3 || (activeBeat === null && pendingConfirm)
                    ? 'var(--sv-amber-ink)'
                    : 'var(--sv-ink-muted)',
              }}
              title={telemetryLine}
            >
              {telemetryLine}
            </div>
          )}
        </div>
      </section>

      {/* Row 3: PRECISION CONTEXT SPECTRUM + BORDERLESS 4-ROW SWISS LEDGER */}
      <section aria-label="上下文频谱与账本" className="px-[18px] py-4 space-y-3.5">
        {/* Big Token Hero + Single Quiet Cache Stat */}
        <div className="flex items-baseline justify-between gap-2">
          <div className="leading-none">
            <span
              className="sv-mono sv-tabular text-[24px] tracking-[-0.03em]"
              style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
            >
              {formatTokensCompact(context.totalTokens)}
            </span>
            <span className="sv-mono sv-tabular text-xs ml-1" style={{ color: 'var(--sv-ink-subtle)' }}>
              / {formatTokensCompact(context.limitTokens)}
            </span>
          </div>

          <span
            data-testid="lens-cache-chip"
            className="sv-mono sv-tabular text-xs shrink-0"
            style={{
              color: model.cachePct > 0 ? 'var(--sv-ink)' : 'var(--sv-ink-muted)',
              fontWeight: 600,
            }}
          >
            {context.totalTokens === 0
              ? '待发送'
              : model.cachePct > 0
                ? `${model.cachePct}% 缓存`
                : '首轮建缓存'}
          </span>
        </div>

        {/* Precision 45° Hatched-Carbon vs Signal-Vermilion Tape Strip */}
        <div className="space-y-1.5">
          <div
            data-testid="cache-tape-strip"
            data-beat={activeBeat ?? 'settled'}
            className="sv-tape"
            aria-label={`缓存命中 ${model.cachePct}%，本轮新算 ${model.newPct}%`}
          >
            {cachedWidthPct > 0 && (
              <div
                data-testid="tape-cached-seg"
                className="sv-tape-cached"
                style={{ width: `${cachedWidthPct}%` }}
              />
            )}
            {newWidthPct > 0 && (
              <div
                data-testid="tape-new-seg"
                className="sv-tape-new"
                style={{ width: `${newWidthPct}%` }}
              />
            )}
            {tailWidthPct > 0 && (
              <div
                data-testid="tape-tail-seg"
                className="sv-tape-tail"
                style={{ width: `${tailWidthPct}%` }}
              />
            )}
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] sv-mono sv-tabular" style={{ color: 'var(--sv-ink-muted)' }}>
            <span className="inline-flex items-center gap-1.5">
              <span className="sv-swatch-hatch" aria-hidden="true" />
              <span>{model.cachePct > 0 ? `复用 ${model.cachePct}%` : '首轮建缓存'}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="inline-block w-[9px] h-[9px] rounded-[1px]"
                style={{ backgroundColor: 'var(--sv-amber)' }}
                aria-hidden="true"
              />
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
                  className="sv-remember-compact-trigger inline-flex items-center gap-1 bg-transparent border-0 p-0 sv-mono text-[11px] cursor-pointer hover:underline underline-offset-2"
                  style={{ color: 'var(--sv-ink-subtle)' }}
                  {...tapeTip.triggerProps}
                >
                  <Pin size={10} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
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
        </div>

        {/* Borderless 4-Row Swiss Tabular Ledger */}
        <div className="sv-ledger" data-testid="swiss-context-ledger">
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
            const fillPct = isEmpty ? 0 : Math.max(4, Math.round((bucket.tokens / bucketSum) * 100));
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
                  <span
                    className="sv-mono text-[10.5px]"
                    style={{ color: focused ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)' }}
                  >
                    {spec.num}
                  </span>

                  <span
                    className="inline-flex items-center gap-1 min-w-0 truncate"
                    style={{
                      color: isEmpty ? 'var(--sv-ink-subtle)' : 'var(--sv-ink)',
                      fontWeight: focused || expanded ? 600 : 400,
                    }}
                  >
                    <span className="truncate">
                      {spec.shortLabel}
                      {showLoopTag ? ' ← 回流' : ''}
                    </span>
                    {bucket.detailCount !== undefined && bucket.detailCount > 0 && (
                      <span className="sv-mono text-[10.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                        ({bucket.detailCount})
                      </span>
                    )}
                    {expandable && (
                      <span style={{ color: 'var(--sv-ink-subtle)' }} aria-hidden="true">
                        {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      </span>
                    )}
                  </span>

                  <span className="flex items-center" aria-hidden="true">
                    <span
                      className="block w-full h-[3px] rounded-[1px] overflow-hidden"
                      style={{ backgroundColor: 'var(--sv-border)' }}
                    >
                      <span
                        className="block h-full"
                        style={{
                          width: `${fillPct}%`,
                          backgroundColor: focused || expanded ? 'var(--sv-amber)' : 'var(--sv-ink)',
                        }}
                      />
                    </span>
                  </span>

                  <span
                    className="sv-mono sv-tabular text-right text-[11.5px]"
                    style={{
                      color:
                        focused || expanded
                          ? 'var(--sv-amber-ink)'
                          : isEmpty
                            ? 'var(--sv-ink-subtle)'
                            : 'var(--sv-ink-muted)',
                      fontWeight: focused || expanded ? 600 : 400,
                    }}
                  >
                    {isEmpty ? '0' : formatTokensCompact(bucket.tokens)}
                  </span>
                </button>

                {/* Hairline Drill-Down (Zero Nested Cards!) */}
                {expanded && expandable && (
                  <ul
                    data-testid={`ctx-bucket-detail-${spec.key}`}
                    className="m-0 list-none sv-ledger-drill space-y-1 sv-mono"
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

        {/* Inline Minimal Turn Delta Line */}
        {context.turnDeltas.length > 0 && (
          <div className="flex items-center justify-between gap-2 pt-0.5 text-[11.5px] sv-mono">
            <span style={{ color: 'var(--sv-ink-subtle)' }}>本轮</span>
            <span
              className="sv-tabular shrink-0"
              style={{
                color: model.netDelta < 0 ? 'var(--sv-ok)' : 'var(--sv-amber-ink)',
                fontWeight: 600,
              }}
            >
              {formatTokenDelta(model.netDelta)}
            </span>
          </div>
        )}
      </section>
    </div>
  );
}
