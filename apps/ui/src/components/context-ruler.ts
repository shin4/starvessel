import type { ConfirmRequest, ContextBucketKey, ContextSnapshot, LoopBeat } from '../core/client';

/** Canonical bucket order of the wire prompt: frozen prefix first, conversation last. */
export const BUCKET_SPEC: { key: ContextBucketKey; num: string; shortLabel: string }[] = [
  { key: 'system', num: '01', shortLabel: '系统' },
  { key: 'rules_and_notes', num: '02', shortLabel: '规则与记住' },
  { key: 'files_and_tools', num: '03', shortLabel: '文件与工具' },
  { key: 'conversation', num: '04', shortLabel: '对话' },
];

export function formatTokensCompact(tokens: number): string {
  if (tokens < 1000) return `${tokens}`;
  return tokens % 1000 === 0 ? `${tokens / 1000}k` : `${(tokens / 1000).toFixed(1)}k`;
}

export interface BucketSplit {
  key: ContextBucketKey;
  num: string;
  shortLabel: string;
  tokens: number;
  /** Tokens of this bucket served from the provider cache (drawn hatched). */
  cached: number;
  /** Tokens of this bucket computed fresh this turn (drawn solid). */
  fresh: number;
}

/**
 * Splits each bucket into its cached and fresh share. The cache covers a prefix of the
 * prompt, so the first `cachedTokens` tokens in bucket order are the reused ones.
 */
export function splitBucketsByCache(context: ContextSnapshot): BucketSplit[] {
  let remainingCached = Math.max(0, Math.min(context.cachedTokens, context.totalTokens));
  return BUCKET_SPEC.map((spec) => {
    const tokens = Math.max(0, context.buckets.find((b) => b.key === spec.key)?.tokens ?? 0);
    const cached = Math.min(tokens, remainingCached);
    remainingCached -= cached;
    return { ...spec, tokens, cached, fresh: tokens - cached };
  });
}

/** Five scale marks from 0 to the window limit. */
export function rulerScaleMarks(limitTokens: number): string[] {
  const limit = Math.max(1, limitTokens);
  return [0, 0.25, 0.5, 0.75, 1].map((f) => formatTokensCompact(Math.round(limit * f)));
}

export function usedPercent(context: ContextSnapshot): number {
  return Math.min(100, Math.round((context.totalTokens / Math.max(1, context.limitTokens)) * 100));
}

export type BeatMark = 'done' | 'run' | 'wait' | 'todo';

/** State of the four loop beats (上下文 / 思考 / 工具 / 答复) for the live turn. */
export function deriveBeatMarks(
  beat: LoopBeat,
  context: ContextSnapshot,
  isRunning: boolean,
  pendingConfirm: ConfirmRequest | null,
): [BeatMark, BeatMark, BeatMark, BeatMark] {
  if (pendingConfirm) return ['done', 'done', 'wait', 'todo'];
  if (isRunning) {
    if (beat.stage === 'assemble') return ['run', 'todo', 'todo', 'todo'];
    if (beat.stage === 'reason') return ['done', 'run', 'todo', 'todo'];
    if (beat.stage === 'check' || beat.stage === 'act') return ['done', 'done', 'run', 'todo'];
    return ['done', 'done', 'done', 'run'];
  }
  if (context.totalTokens > 0) return ['done', 'done', 'done', 'done'];
  return ['todo', 'todo', 'todo', 'todo'];
}

export const BEAT_NAMES = ['上下文', '思考', '工具', '答复'] as const;
