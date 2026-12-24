import { getT } from '../i18n';
import type { ConfirmRequest, ContextSnapshot, HookApplied, LoopBeat, ServerEvent, SessionEntry, StreamDelta, UndoReport } from './bindings';

export type ClientErrorKind = 'host_mismatch' | 'keychain' | 'offline' | 'busy' | 'invalid' | 'generic';

export interface DeskError {
  kind: ClientErrorKind;
  message: string;
  detail?: string;
}

export function offlineError(): DeskError {
  return { kind: 'offline', message: getT().errors.offline };
}

// Only the generic Ask-mode reason in sv-core/src/rules.rs is a trust-mode prompt.
// Preserve specific rule, config and high-impact warnings verbatim.
export function isAskModeCommand(req: ConfirmRequest) {
  return req.trustMode === 'ask' && req.toolName === 'exec' && req.reason === '需要确认本次操作';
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

// Older JSONL turn_index values count model iterations. Follow parent IDs for ownership,
// including a fork made while the old branch is still visible.
export function indexTurns(entries: SessionEntry[]) {
  let total = 0;
  let lanes = 0;
  /** `lane` 0 is the original conversation. Every fork opens the next one. */
  type Node = { user?: SessionEntry; assistant?: SessionEntry; number: number; lane: number; notes: string[] };
  const nodes = new Map<string, Node>();
  const branches = [];
  let current: Node = { number: 0, lane: 0, notes: [] };
  for (const entry of entries) {
    const parent = (entry.parent && nodes.get(entry.parent)) || current;
    const isUser = entry.type === 'user';
    if (isUser) total += 1;
    const node: Node = {
      user: isUser ? entry : parent.user,
      assistant: isUser ? undefined : entry.type === 'assistant' && !entry.synthetic && !entry.peer_track ? entry : parent.assistant,
      number: isUser ? total : parent.number,
      lane: entry.branch_label ? (lanes += 1) : parent.lane,
      notes: entry.type === 'notes' && entry.items ? entry.items : parent.notes,
    };
    nodes.set(entry.id, node);
    if (isUser || entry.branch_label) branches.push({ entry, ...node });
    if (entry.type !== 'meta') current = node;
  }
  return { total, nodes, branches, current };
}

export type TurnIndex = ReturnType<typeof indexTurns>;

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
 * Formats positive or negative token deltas cleanly (e.g. `+1.9k`, `−4.5k`, `−250`).
 */
export function formatTokenDelta(tokensDelta: number): string {
  const sign = tokensDelta < 0 ? '−' : '+';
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

// Chunks are transient. The daemon's durable entry replaces the placeholder, including
// for exec, which streams text but commits a tool_result without a stream_done.
export function applyStreamDelta(
  prev: SessionEntry[],
  delta: StreamDelta,
  nowSec = 0,
): { entries: SessionEntry[]; activeStreamId?: string | null } {
  if (delta.kind === 'stream_done') return { entries: prev, activeStreamId: null };
  const id = delta.kind === 'entry_added' ? delta.entry.id : delta.entryId;
  const idx = prev.findIndex((e) => e.id === id);
  if (delta.kind === 'entry_added') {
    const entries = prev.slice();
    // Notes can commit during a stream. Preserve commit order when replacing its placeholder.
    if (idx >= 0 && prev[idx].synthetic && prev[idx].type === 'assistant') {
      entries.splice(idx, 1);
      entries.push(delta.entry);
    } else {
      entries[idx < 0 ? entries.length : idx] = delta.entry;
    }
    return { entries, activeStreamId: delta.entry.type === 'tool_result' ? null : undefined };
  }
  const entry: SessionEntry = prev[idx] ?? {
    id, parent: prev.at(-1)?.id ?? null, ts: nowSec, synthetic: true, type: 'assistant', text: '',
  };
  if (!entry.synthetic || entry.type !== 'assistant') return { entries: prev }; // late replay after durable commit
  const entries = prev.slice();
  entries[idx < 0 ? entries.length : idx] = delta.kind === 'text_delta'
    ? { ...entry, text: (entry.text ?? '') + delta.chunk }
    : { ...entry, thought: { ...entry.thought, summary: (entry.thought?.summary ?? '') + delta.chunk } };
  return { entries, activeStreamId: id };
}

export interface Inspection {
  entryId: string;
  callId?: string;
  ruleId?: string;
}

interface SessionState {
  id: string;
  entries: SessionEntry[];
  beat?: LoopBeat;
  context?: ContextSnapshot;
  selection?: number;
  inspection?: Inspection;
  pendingHooks?: HookApplied[];
  pendingConfirm: ConfirmRequest | null;
  confirmError: string | null;
  streamingEntryId: string | null;
  lastUndoReport: UndoReport | null;
}

export const emptySession: SessionState = {
  id: '', entries: [], pendingConfirm: null, confirmError: null, streamingEntryId: null, lastUndoReport: null,
};

type SessionAction = ServerEvent
  | { kind: 'open'; sessionId: string; entries: SessionEntry[] }
  | { kind: 'offline' | 'dismiss_undo' }
  | { kind: 'select'; selection: number; inspection?: Inspection }
  | { kind: 'decision'; id: string; error?: string }
  | { kind: 'undo'; sessionId: string; userId: string; report: UndoReport };

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  if (action.kind === 'open') return { ...emptySession, id: action.sessionId, entries: action.entries };
  if ('sessionId' in action && action.sessionId !== state.id) return state;
  switch (action.kind) {
    case 'offline':
      return { ...emptySession, entries: state.entries, context: state.context };
    case 'select':
      return { ...state, selection: action.selection, inspection: action.inspection };
    case 'decision':
      if (state.pendingConfirm?.id !== action.id) return state;
      return action.error ? { ...state, confirmError: action.error }
        : { ...state, pendingConfirm: null, confirmError: null };
    case 'confirm_needed':
      return { ...state, pendingConfirm: action.req, confirmError: null };
    case 'loop_beat': {
      const done = action.beat.state === 'done' || action.beat.state === 'idle';
      return { ...state, beat: action.beat,
        pendingHooks: done ? undefined : state.pendingHooks,
        streamingEntryId: done || action.beat.state === 'paused' ? null : state.streamingEntryId,
        pendingConfirm: done ? null : state.pendingConfirm, confirmError: done ? null : state.confirmError };
    }
    case 'context_snapshot':
      return { ...state, context: action.snapshot };
    case 'hook_applied':
      // A rule may pause the loop before the assistant or terminal meta is committed.
      return { ...state, pendingHooks: [...(state.pendingHooks ?? []), action.hook] };
    case 'delta': {
      const d = action.delta;
      const { entries, activeStreamId } = applyStreamDelta(state.entries, d);
      const id = d.kind === 'entry_added' ? d.entry.id : d.entryId;
      const follow = entries.length > state.entries.length && d.kind === 'entry_added'
        && (d.entry.type === 'user' || d.entry.branch_label);
      const end = activeStreamId === null && id === state.streamingEntryId;
      const streamingEntryId = end ? null : activeStreamId ?? state.streamingEntryId;
      if (entries === state.entries && streamingEntryId === state.streamingEntryId) return state;
      return { ...state, entries, streamingEntryId,
        ...(d.kind === 'entry_added' && d.entry.hook_applied && { pendingHooks: undefined }),
        ...(follow && { selection: undefined, inspection: undefined, context: undefined }) };
    }
    case 'dismiss_undo':
      return { ...state, lastUndoReport: null };
    case 'undo': {
      const { nodes } = indexTurns(state.entries);
      const entries = state.entries.map((entry) => {
        if (!entry.changes || nodes.get(entry.id)?.user?.id !== action.userId) return entry;
        return { ...entry, changes: entry.changes.map((c) =>
          c.source === 'starvessel' && action.report.restoredFiles.includes(c.path) ? { ...c, reverted: true } : c) };
      });
      return { ...state, entries, lastUndoReport: action.report };
    }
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
