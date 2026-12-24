import type { ContextBucketKey, ContextSnapshot } from '../core/client';

/** Canonical bucket order of the wire prompt: frozen prefix first, conversation last. */
export const BUCKET_SPEC: ContextBucketKey[] = ['system', 'rules_and_notes', 'files_and_tools', 'conversation'];

export function formatTokensCompact(tokens: number): string {
  if (tokens < 1000) return `${tokens}`;
  return tokens % 1000 === 0 ? `${tokens / 1000}k` : `${(tokens / 1000).toFixed(1)}k`;
}

export function usedPercent(context: ContextSnapshot): number {
  return Math.min(100, Math.round((context.totalTokens / Math.max(1, context.limitTokens)) * 100));
}

export interface WindowShares {
  limit: number;
  usedPct: number;
  cachePct: number;
  cachedTokens: number;
  freshTokens: number;
  /** Reused cache share of the full window limit (0..100). */
  cachedLimitPct: number;
  /** Freshly computed share of the full window limit (0..100). */
  freshLimitPct: number;
}

/**
 * Computes window shares for the single unified context bar (both TopBar micro-bar and Porthole drawer):
 * hatch = reused cache, solid = computed this turn, blank = headroom left in window.
 */
export function splitContextWindow(context: ContextSnapshot): WindowShares {
  const limit = Math.max(1, context.limitTokens);
  const total = Math.max(0, context.totalTokens);
  const cachedTokens = Math.max(0, Math.min(context.cachedTokens, total));
  const freshTokens = Math.max(0, total - cachedTokens);
  const usedPct = Math.min(100, Math.round((total / limit) * 100));
  const cachePct = total > 0 ? Math.min(100, Math.max(0, Math.round(context.cacheHitRatio * 100))) : 0;
  const usedShare = Math.min(100, (total / limit) * 100);
  const cachedLimitPct = Math.min(usedShare, (cachedTokens / limit) * 100);
  const freshLimitPct = Math.max(0, usedShare - cachedLimitPct);
  return {
    limit,
    usedPct,
    cachePct,
    cachedTokens,
    freshTokens,
    cachedLimitPct,
    freshLimitPct,
  };
}

/** Default `compact_threshold_ratio` in crates/sv-core/src/context.rs: the kernel compacts at this share of the window.
 * The UI only labels it on the ruler. */
export const COMPACT_AT = 0.85;

export interface RulerScale {
  max: number;
  major: number;
  minor: number;
  /** The scale is the whole window, so its right end closes. */
  whole: boolean;
}

/**
 * Scale shared by every request of one turn: a round number with room above the largest one,
 * so growth stays visible in a 128k window. Once that would pass the compaction mark the whole
 * window is drawn instead.
 */
export function rulerScale(largest: number, limit: number): RulerScale {
  const target = Math.max(1, largest) * 1.15;
  const unit = 5 * 10 ** (Math.floor(Math.log10(target)) - 1);
  const max = Math.max(5, Math.ceil(target / unit) * unit);
  if (limit > 0 && max >= limit * COMPACT_AT) return { max: limit, major: limit / 4, minor: limit / 32, whole: true };
  const power = 10 ** Math.floor(Math.log10(max / 5));
  const major = [1, 2, 5, 10].map((n) => n * power).find((step) => max / step <= 5)!;
  return { max, major, minor: major / 10, whole: false };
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

/** Unified-diff content lines only: keeps +/- body lines, drops `+++`/`---` file headers. */
export function diffContentLines(diff: string): string[] {
  return diff
    .split('\n')
    .filter((l) => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---'));
}
