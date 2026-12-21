import type { ContextBucketKey, ContextSnapshot } from '../core/client';

/** Canonical bucket order of the wire prompt: frozen prefix first, conversation last. */
export const BUCKET_SPEC: { key: ContextBucketKey; num: string }[] = [
  { key: 'system', num: '01' },
  { key: 'rules_and_notes', num: '02' },
  { key: 'files_and_tools', num: '03' },
  { key: 'conversation', num: '04' },
];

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
