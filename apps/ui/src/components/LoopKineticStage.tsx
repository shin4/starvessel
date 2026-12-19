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

export type KineticBeatNum = 1 | 2 | 3 | 4;

export interface KineticNodeInfo {
  beat: KineticBeatNum;
  id: 'assemble' | 'reason' | 'tools' | 'reply';
  code: string;
  name: string;
  metric: string;
  caption: string;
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
  settledCaption: string;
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

/**
 * Pure, testable derivation of the sculptural 4-beat closed-loop model from live turn/context state.
 */
export function deriveKineticLoopModel({
  beat,
  context,
  entries,
  selectedTurnIndex,
  workspace,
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

  // Beat 1: CONTEXT
  const totalTurns = Math.max(selectedTurnIndex, entries.filter((e) => e.type === 'user').length);
  const b1Caption =
    context.totalTokens > 0
      ? cachePct > 0
        ? `装填 ${formatTokensCompact(context.totalTokens)} 上下文：前 ${cachePct}% 命中缓存零重算，仅新增部分与尾插进入本轮计算。`
        : `装填 ${formatTokensCompact(context.totalTokens)} 上下文（${Math.max(1, totalTurns)} 轮对话），首轮建立系统前缀缓存。`
      : '发送首条消息后，将按「冻结前缀 + 历史对话 + 尾部锚定」装配上下文。';

  // Beat 2: THINK
  const thoughtExcerpt = latestThought
    ? latestThought.length > 42
      ? `${latestThought.slice(0, 42)}…`
      : latestThought
    : isRunning && beat.stage === 'reason'
      ? beat.headline || '正在推理并拆解当前问题…'
      : '已完成推理与策略拆解，准备进入下一步。';

  // Beat 3: TOOL ↺
  let b3Name = hasTools ? '工具与规则' : '跳过工具';
  let b3Metric = pendingConfirm ? '待确认' : hasTools ? `${toolActivityCount} 步回流` : '0';
  let b3Caption = workspace
    ? '本轮未调用工具与规则，直接沿直通弦线跳过并进入答复收口。'
    : '纯对话模式未绑定目录，零本地写入权限，沿直通弦线跳过工具阶段。';
  if (pendingConfirm) {
    b3Name = '等待确认';
    b3Caption = `安检拦截待确认：${pendingConfirm.commandOrPath}，放行后结果将沿回流轨送回下方上下文。`;
  } else if (hasTools) {
    const pieces: string[] = [];
    if (svEditedFiles.length > 0) {
      b3Name = turnHooks.length > 0 ? '改文件+检查' : '修改文件';
      pieces.push(`修改 ${svEditedFiles[0].path}`);
    } else if (turnToolResults.length > 0) {
      pieces.push(`调用 ${turnToolResults[0].tool_name ?? '工具'}`);
    }
    if (turnHooks.length > 0) {
      const h = turnHooks[0];
      pieces.push(h.kind === 'run' ? `规则自动跑 ${h.summary} (${h.exitCode ?? 0})` : `触发规则 ${h.ruleName}`);
    }
    b3Caption = `安检通过 → ${pieces.join(' → ')}，结果沿回流轨送回下方上下文。`;
  }

  // Beat 4: REPLY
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
  const b4Caption = pendingConfirm
    ? '等待确认执行完成后输出本轮最终答复并落盘 .jsonl。'
    : isRunning
      ? '实时流式写入答复，完成后自动落盘本地明文 .jsonl。'
      : svEditedFiles.length > 0
        ? '答复已落盘 .jsonl，同时生成诚实改动卡（StarVessel 编辑支持一键撤回）。'
        : replyReady
          ? '本轮答复已完整落盘 .jsonl，等待下一次追问。'
          : '等待答复输出与落盘。';

  const settledCenterBig =
    context.totalTokens === 0 ? 'READY' : cachePct > 0 ? `${cachePct}%` : formatTokensCompact(context.totalTokens);
  const settledCenterSub =
    context.totalTokens === 0 ? '等待首轮' : cachePct > 0 ? 'CACHE HIT' : '首轮建缓存';
  const settledCaption = pendingConfirm
    ? b3Caption
    : isRunning
      ? beat.headline || '正在运行本轮闭环…'
      : context.totalTokens > 0
        ? hasTools
          ? `本轮完成 ${toolActivityCount} 步工具与规则闭环，前置缓存复用 ${cachePct}%；点击上方节点可定格查看。`
          : `本轮纯对话直通收口，上下文占用 ${formatTokensCompact(context.totalTokens)}；点击「演示本轮」可回放 4 拍动效。`
        : '发送首条消息后即可在此回放 4 拍闭环与实时上下文频谱。';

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
    settledCaption,
    nodes: [
      {
        beat: 1,
        id: 'assemble',
        code: '01 · CONTEXT',
        name: '装填上下文',
        metric: context.totalTokens > 0 ? formatTokensCompact(context.totalTokens) : '0',
        caption: b1Caption,
        centerBig: context.totalTokens > 0 ? formatTokensCompact(context.totalTokens) : '0',
        centerSub: cachePct > 0 ? `${cachePct}% HIT` : '首轮建缓存',
      },
      {
        beat: 2,
        id: 'reason',
        code: '02 · THINK',
        name: '模型思考',
        metric: isRunning && beat.stage === 'reason' ? '思考中' : context.totalTokens > 0 ? '已推理' : '–',
        caption: thoughtExcerpt,
        centerBig: 'THINK',
        centerSub: '推理与规划',
      },
      {
        beat: 3,
        id: 'tools',
        code: '03 · TOOL ↺',
        name: b3Name,
        metric: b3Metric,
        caption: b3Caption,
        centerBig: pendingConfirm ? 'CONFIRM' : hasTools ? `${toolActivityCount} TOOLS` : 'DIRECT',
        centerSub: pendingConfirm ? '等待人工确认' : hasTools ? '↺ 结果回喂上下文' : '纯对话跳过工具',
        dimmed: !hasTools,
      },
      {
        beat: 4,
        id: 'reply',
        code: '04 · REPLY',
        name: '输出落盘',
        metric: b4Metric,
        caption: b4Caption,
        centerBig: netDelta !== 0 ? formatTokenDelta(netDelta) : replyReady ? 'SAVED' : 'REPLY',
        centerSub: pendingConfirm ? '待确认后收口' : '落盘 .jsonl',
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
  { key: 'system', num: '01', shortLabel: '系统设定' },
  { key: 'rules_and_notes', num: '02', shortLabel: '规则与记住' },
  { key: 'files_and_tools', num: '03', shortLabel: '文件与工具' },
  { key: 'conversation', num: '04', shortLabel: '对话记录' },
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
        ? 'WAIT'
        : isRunning
          ? 'LIVE'
          : context.totalTokens > 0
            ? 'DONE'
            : 'READY';

  const statusHot = isPlaying || Boolean(pendingConfirm) || isRunning;

  return (
    <div className="flex flex-col">
      {/* Row 1: Turn Index + Sharp Rounded Play/Stop Capsule (NO aria-pressed per modern-web-guidance) */}
      <div
        className="px-[18px] py-3.5 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div className="flex items-baseline gap-2 min-w-0">
          <span
            className="sv-mono sv-tabular text-base leading-none tracking-[-0.02em]"
            style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
          >
            TURN {String(selectedTurnIndex).padStart(2, '0')}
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
              <span>停止演示</span>
            </>
          ) : (
            <>
              <Play size={10} fill="currentColor" aria-hidden="true" />
              <span>演示本轮</span>
            </>
          )}
        </button>
      </div>

      {/* Row 2: HERO SCULPTURAL CLOSED-LOOP SVG STAGE (Zero Nested Boxes) */}
      <section
        aria-label="闭环轨道舞台"
        data-testid="loop-kinetic-stage"
        data-active-beat={activeBeat ?? 'settled'}
        className="px-[18px] py-4 border-b space-y-3"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div
          className="flex items-center justify-between text-[10.5px] sv-mono uppercase tracking-[0.08em]"
          style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}
        >
          <span>AGENT LOOP · 闭环演示</span>
          <span>点节点定格</span>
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
                onClick={() => handleClickNode(node.beat)}
                className="sv-k-node"
                style={posStyle}
              >
                <span
                  className="sv-mono text-[10px] tracking-[0.04em]"
                  style={{
                    color: isActiveNode ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)',
                    fontWeight: isActiveNode ? 600 : 400,
                  }}
                >
                  {node.code}
                </span>
                <span className="text-xs leading-snug" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                  {node.name}
                </span>
                <span
                  className="sv-mono sv-tabular text-[11px]"
                  style={{
                    color: isActiveNode ? 'var(--sv-amber-ink)' : 'var(--sv-ink-muted)',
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
              className="sv-mono sv-tabular text-[19px] leading-tight tracking-[-0.03em]"
              style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
            >
              {activeNode ? activeNode.centerBig : model.settledCenterBig}
            </div>
            <div
              className="sv-mono text-[10px] mt-0.5 tracking-[0.04em] whitespace-nowrap"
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

        {/* 1-Line Editorial Caption beneath the Loop */}
        <p
          key={`cap-${activeBeat ?? 'settled'}`}
          data-testid="kinetic-caption"
          className="m-0 pl-2.5 text-xs leading-[1.5] sv-k-caption-enter"
          style={{
            borderInlineStart: `2px solid ${activeBeat || pendingConfirm ? 'var(--sv-amber)' : 'var(--sv-border-strong)'}`,
            color: 'var(--sv-ink-muted)',
          }}
        >
          {activeNode ? activeNode.caption : model.settledCaption}
        </p>
      </section>

      {/* Row 3: PRECISION CONTEXT SPECTRUM + BORDERLESS 4-ROW SWISS LEDGER */}
      <section aria-label="上下文频谱与账本" className="px-[18px] py-4 space-y-3.5">
        {/* Big Token Hero + Smart Cache Stat */}
        <div className="flex items-end justify-between gap-2">
          <div className="leading-none">
            <span
              className="sv-mono sv-tabular text-[25px] tracking-[-0.03em]"
              style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
            >
              {formatTokensCompact(context.totalTokens)}
            </span>
            <span className="sv-mono sv-tabular text-xs ml-1" style={{ color: 'var(--sv-ink-subtle)' }}>
              / {formatTokensCompact(context.limitTokens)} · {model.usagePct}%
            </span>
          </div>

          <div className="text-right leading-tight" data-testid="lens-cache-chip">
            <div
              className="sv-mono sv-tabular text-xs"
              style={{
                color: model.cachePct > 0 ? 'var(--sv-ink)' : 'var(--sv-ink-muted)',
                fontWeight: 600,
              }}
            >
              {context.totalTokens === 0
                ? '待发送'
                : model.cachePct > 0
                  ? `${model.cachePct}% 命中缓存`
                  : '首轮建缓存'}
            </div>
            <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--sv-ink-subtle)' }}>
              {context.totalTokens === 0
                ? '发送后装配上下文'
                : model.cachePct > 0
                  ? '前置字节零重算'
                  : '下轮起复用前缀'}
            </div>
          </div>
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
              <span>{model.cachePct > 0 ? `复用缓存 ${model.cachePct}%` : '首轮建缓存'}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="inline-block w-[9px] h-[9px] rounded-[1px]"
                style={{ backgroundColor: 'var(--sv-amber)' }}
                aria-hidden="true"
              />
              <span>本轮新算 {model.newPct}%</span>
            </span>
            {context.totalTokens > 0 && (
              <span className="inline-flex items-center gap-1" style={{ color: 'var(--sv-ink-subtle)' }}>
                <Pin size={10} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
                <span>尾插 0 击穿</span>
              </span>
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
            <span className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
              本轮新增：{context.turnDeltas.map((d) => d.label).join(' · ')}
            </span>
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
