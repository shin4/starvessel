import { getT } from '../i18n';
import type { LoopBeat, SessionEntry, StreamDelta } from './bindings';

export type ClientErrorKind = 'host_mismatch' | 'keychain' | 'offline' | 'busy' | 'invalid' | 'generic';

export interface DeskError {
  kind: ClientErrorKind;
  message: string;
  detail?: string;
}

export function offlineError(): DeskError {
  return { kind: 'offline', message: getT().errors.offline };
}

/**
 * Classifies real `sv-daemon` / Tauri host error strings into actionable UI feedback in the active locale.
 * The daemon reports errors in Chinese, so the matching below stays on the Chinese source strings.
 * Matches `crates/sv-daemon/src/lib.rs` (`DaemonError`) and `apps/desktop-tauri/src-tauri/src/daemon.rs`.
 */
export function classifyClientError(err: unknown, fallbackMessage?: string): DeskError {
  const t = getT().errors;
  const fallback = fallbackMessage ?? t.fallback;
  const raw =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : fallback;

  const msg = raw.trim() || fallback;
  const lower = msg.toLowerCase();

  if (msg.includes('主机或端口已变化') || lower.includes('host_mismatch') || lower.includes('host mismatch')) {
    return {
      kind: 'host_mismatch',
      message: t.hostMismatch,
    };
  }

  if (
    msg.includes('密钥未配置') ||
    msg.includes('钥匙串') ||
    lower.includes('keychain') ||
    lower.includes('api key')
  ) {
    return {
      kind: 'keychain',
      message: t.keychain,
    };
  }

  if (msg.includes('星舟服务未连接') || lower.includes('offline') || lower.includes('broken pipe')) {
    return offlineError();
  }

  if (msg.includes('会话仍在运行') || lower.includes('busy')) {
    return {
      kind: 'busy',
      message: t.busy,
    };
  }

  if (msg.includes('配置或参数无效') || lower.includes('invalid')) {
    return {
      kind: 'invalid',
      message: msg,
    };
  }

  return { kind: 'generic', message: msg };
}

/**
 * Computes sequential 1-based display turn numbers across a session's entries,
 * honoring explicit `turn_index` when provided and falling back cleanly to the
 * running `user` turn count (for live `sv-daemon` entries where `turn_index` is omitted).
 */
export function computeTurnNumbers(entries: SessionEntry[]): Map<string, number> {
  const map = new Map<string, number>();
  let currentTurn = 0;

  for (const entry of entries) {
    if (entry.type === 'session_meta' || entry.type === 'notes') {
      continue;
    }
    if (entry.type === 'user') {
      currentTurn = entry.turn_index ?? currentTurn + 1;
      map.set(entry.id, currentTurn);
    } else {
      const resolved = entry.turn_index ?? (currentTurn > 0 ? currentTurn : 1);
      if (resolved > currentTurn) currentTurn = resolved;
      map.set(entry.id, resolved);
    }
  }

  return map;
}

/**
 * Resolves the enclosing `user` entry ID for an assistant or `tool_result` entry.
 * Real `sv-daemon` keys `.undo/<turn_id>/` by the user turn entry ID (`runs.rs:116`).
 */
export function findEnclosingUserTurnId(entries: SessionEntry[], entryId: string): string {
  const idx = entries.findIndex((e) => e.id === entryId);
  if (idx < 0) return entryId;
  for (let i = idx; i >= 0; i -= 1) {
    if (entries[i].type === 'user') {
      return entries[i].id;
    }
  }
  return entryId;
}

/**
 * Returns the latest pinned notes list from an append-only JSONL entry stream
 * (matching `crates/sv-daemon/src/executor/runs.rs:110`).
 */
export function getLatestNotes(entries: SessionEntry[]): string[] {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i];
    if (e.type === 'notes' && Array.isArray(e.items)) {
      return e.items;
    }
  }
  return [];
}

/**
 * Returns true when a terminal `done` LoopBeat carries an abnormal stop rationale
 * (matching `crates/sv-daemon/src/executor/runs.rs:stop_message`, where normal
 * completion has `rationale: undefined` and user cancellation is `"已取消"`).
 */
export function isAbnormalDoneBeat(beat: LoopBeat): boolean {
  const reason = beat.rationale?.trim();
  return beat.state === 'done' && Boolean(reason) && reason !== '已取消';
}

/**
 * Formats positive or negative token deltas cleanly (e.g. `+1.9k`, `-4.5k`, `-250`).
 */
export function formatTokenDelta(tokensDelta: number): string {
  const sign = tokensDelta < 0 ? '-' : '+';
  const abs = Math.abs(tokensDelta);
  const formatted = abs >= 1000 ? `${(abs / 1000).toFixed(1)}k` : `${abs}`;
  return `${sign}${formatted}`;
}

/**
 * Resolves a relative `"blobs/<file>"` pointer against the session's `.blobs/` directory
 * derived from `session.jsonlPath` (`~/.starvessel/sessions/<id>.jsonl` -> `.../<id>.blobs/<file>`).
 */
export function resolveBlobPath(sessionJsonlPath: string, blob: string): string {
  if (blob.startsWith('blobs/') && sessionJsonlPath.endsWith('.jsonl')) {
    return `${sessionJsonlPath.slice(0, -'.jsonl'.length)}.blobs/${blob.slice('blobs/'.length)}`;
  }
  return blob;
}
function nextTurnIndexForLiveEntry(entries: SessionEntry[]): number {
  let maxTurn = 0;
  let userCount = 0;
  for (const e of entries) {
    if (e.type === 'user') userCount += 1;
    if (e.turn_index && e.turn_index > maxTurn) maxTurn = e.turn_index;
  }
  return Math.max(maxTurn, userCount, 1);
}

/**
 * Pure, idempotent reducer applying a `StreamDelta` from either live `sv-daemon`
 * (`text_delta`/`thought_delta` BEFORE durable `entry_added`) or `FixtureClient`
 * (`entry_added` BEFORE `text_delta`), plus reconnect replays without duplication.
 */
export function applyStreamDelta(
  prev: SessionEntry[],
  delta: StreamDelta,
  nowSec = Math.floor(Date.now() / 1000),
): { entries: SessionEntry[]; activeStreamId?: string | null; turnIndex?: number } {
  switch (delta.kind) {
    case 'entry_added': {
      const incoming = delta.entry;
      let existingIdx = prev.findIndex((e) => e.id === incoming.id);
      // Match durable peer assistant entry (random 8-hex ID) against synthetic `e_peer_<trackId>` card
      if (existingIdx < 0 && incoming.peer_track?.trackId) {
        existingIdx = prev.findIndex(
          (e) => e.peer_track?.trackId === incoming.peer_track?.trackId,
        );
      }
      if (existingIdx >= 0) {
        const existing = prev[existingIdx];
        const isToolResult = incoming.type === 'tool_result';
        const merged: SessionEntry = {
          ...existing,
          ...incoming,
          synthetic: incoming.synthetic,
          turn_index: incoming.turn_index ?? existing.turn_index,
          // Live `exec` streams chunks as `text_delta` into a synthetic placeholder, then commits
          // a durable `tool_result` with `output`/`summary` and NO `text` and NO `stream_done`.
          text: isToolResult
            ? incoming.text
            : incoming.text !== undefined
              ? incoming.text
              : existing.text,
          thought: isToolResult ? incoming.thought : (incoming.thought ?? existing.thought),
        };
        const next = prev.slice();
        next[existingIdx] = merged;
        return {
          entries: next,
          activeStreamId: isToolResult ? null : undefined,
          turnIndex: merged.turn_index,
        };
      }
      const next = [...prev, incoming];
      const computedTurn =
        incoming.turn_index ??
        (incoming.type === 'user' || incoming.type === 'assistant'
          ? computeTurnNumbers(next).get(incoming.id)
          : undefined);
      return {
        entries: next,
        activeStreamId:
          incoming.type === 'tool_result'
            ? null
            : incoming.type === 'assistant' && !incoming.text
              ? incoming.id
              : undefined,
        turnIndex: computedTurn,
      };
    }

    case 'text_delta': {
      const idx = prev.findIndex((e) => e.id === delta.entryId);
      if (idx >= 0) {
        const current = prev[idx];
        const next = prev.slice();
        next[idx] = { ...current, text: (current.text ?? '') + delta.chunk };
        return { entries: next, activeStreamId: delta.entryId };
      }
      const liveTurn = nextTurnIndexForLiveEntry(prev);
      const placeholder: SessionEntry = {
        id: delta.entryId,
        synthetic: true,
        parent: prev[prev.length - 1]?.id ?? null,
        ts: nowSec,
        type: 'assistant',
        turn_index: liveTurn,
        text: delta.chunk,
      };
      return {
        entries: [...prev, placeholder],
        activeStreamId: delta.entryId,
        turnIndex: liveTurn,
      };
    }

    case 'thought_delta': {
      const idx = prev.findIndex((e) => e.id === delta.entryId);
      if (idx >= 0) {
        const current = prev[idx];
        const next = prev.slice();
        next[idx] = {
          ...current,
          thought: {
            ...current.thought,
            summary: (current.thought?.summary ?? '') + delta.chunk,
          },
        };
        return { entries: next, activeStreamId: delta.entryId };
      }
      const liveTurn = nextTurnIndexForLiveEntry(prev);
      const placeholder: SessionEntry = {
        id: delta.entryId,
        synthetic: true,
        parent: prev[prev.length - 1]?.id ?? null,
        ts: nowSec,
        type: 'assistant',
        turn_index: liveTurn,
        thought: { summary: delta.chunk },
        text: '',
      };
      return {
        entries: [...prev, placeholder],
        activeStreamId: delta.entryId,
        turnIndex: liveTurn,
      };
    }

    case 'stream_done':
      return { entries: prev, activeStreamId: null };
  }
}

export const SCROLL_PIN_THRESHOLD_PX = 48;

/**
 * Returns true when the scroll viewport is within `threshold` px of the bottom edge.
 * Used by TurnStream auto-follow scroll to pause automatically when the user scrolls up.
 */
export function isNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  threshold: number = SCROLL_PIN_THRESHOLD_PX,
): boolean {
  if (scrollHeight <= clientHeight) return true;
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

/**
 * Pure transition helper for TurnStream auto-follow scroll.
 * Only genuine upward scroll intent (`scrollTop < prevScrollTop`) unpins auto-follow when
 * outside the bottom threshold; downward growth or queued async `scroll` events from
 * `ResizeObserver` auto-scrolling never falsely unpin when tall tables/code blocks expand >48px.
 */
export function shouldUnpinAutoFollow(params: {
  scrollTop: number;
  prevScrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  isProgrammaticScroll: boolean;
  threshold?: number;
}): 'pin' | 'unpin' | 'keep' {
  if (isNearBottom(params.scrollTop, params.clientHeight, params.scrollHeight, params.threshold)) {
    return 'pin';
  }
  if (!params.isProgrammaticScroll && params.scrollTop < params.prevScrollTop) {
    return 'unpin';
  }
  return 'keep';
}

/**
 * Formats a unix timestamp (seconds) into a quiet compact relative/HH:MM timestamp for the session list.
 */
export function formatSessionTime(updatedAtSec: number, nowMs: number = Date.now()): string {
  if (!updatedAtSec || updatedAtSec <= 0) return '';
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - updatedAtSec);
  if (diffSec < 90) return getT().common.justNow;
  if (diffSec < 3600) return getT().common.minutesAgo(Math.max(1, Math.floor(diffSec / 60)));
  const d = new Date(updatedAtSec * 1000);
  const now = new Date(nowMs);
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
