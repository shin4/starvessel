import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { ArrowDown, ArrowUpRight, ChevronDown, ChevronRight, FileText, GitBranch, Pin, Plus, X } from 'lucide-react';
import type {
  CoreClient,
  FileChangeItem,
  HookApplied,
  PeerTrackUpdate,
  SessionEntry,
  UndoReport,
} from '../core/client';
import {
  SCROLL_PIN_THRESHOLD_PX,
  indexTurns,
  isNearBottom,
  type Inspection,
  type TurnIndex,
  resolveBlobPath,
  shouldUnpinAutoFollow,
} from '../core/stream-reducer';
import { getT, useT } from '../i18n';
import { useTurnWindow } from './useTurnWindow';
import { TurnList } from './TurnList';
import { MarkdownBlocks } from './MarkdownBlocks';
import { describeToolArgs, formatDurationMs, ruleCommand } from './request-history';

export interface TurnStreamHandle {
  reveal: (entryId: string, hookId?: string) => void;
}

type InspectEntry = (target: Inspection) => void;

function InspectLink({ id, hook, callId, inspect, label }: {
  id: string; hook?: HookApplied; callId?: string; inspect?: InspectEntry; label: string;
}) {
  const t = useT().loopStage;
  return inspect ? (
    <button type="button" className="sv-step-kind sv-inspect-link" data-testid="inspect-chat-step"
      aria-label={t.inspect + ' · ' + label} title={t.inspect} onClick={e => {
        e.stopPropagation();
        inspect({ entryId: id, callId, ruleId: hook?.ruleId });
      }}>{label}</button>
  ) : <span className="sv-step-kind">{label}</span>;
}

export interface TurnStreamProps {
  ref?: Ref<TurnStreamHandle>;
  onInspectEntry?: InspectEntry;
  sessionId: string;
  entries: SessionEntry[];
  turns?: TurnIndex;
  sessionJsonlPath: string;
  streamingEntryId: string | null;
  isRunning: boolean;
  selectedTurnIndex: number;
  lastUndoReport: UndoReport | null;
  scrollToBottomSignal?: number;
  openNotesSignal?: number;
  onDismissUndoReport: () => void;
  onSelectTurn: (turnIndex: number) => void;
  onForkFromEntry: (entryId: string) => void;
  onUndoTurn: (entryId: string) => void;
  onRecoverInput?: (text: string) => void;
  onSaveSteerAsRule: (text: string) => void;
  onOpenDiff: (change: FileChangeItem) => void;
  onUpdateNotes: (notes: string[]) => void;
  client: CoreClient;
  onNotify: (msg: string) => void;
  onError?: (err: unknown, fallback: string) => void;
}

function formatElapsed(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatPeerUsage(usage: PeerTrackUpdate['usage']): string {
  const t = getT().turnStream;
  switch (usage.kind) {
    case 'exact':
      return t.usageExact(usage.inputTokens.toLocaleString(), usage.outputTokens.toLocaleString());
    case 'external_subscription':
      return t.usageSubscription(usage.label);
    case 'unknown':
      return t.usageUnknown;
  }
}

function isFailedHook(hook: HookApplied): boolean {
  return hook.kind === 'run' && hook.exitCode !== undefined && hook.exitCode !== 0;
}

function isRoutineStreamEntry(entry: SessionEntry): boolean {
  if (entry.type === 'tool_result') {
    const failed = entry.ok === false || entry.interrupted || entry.uncertain;
    const hasChanges = Boolean(entry.changes && entry.changes.length > 0);
    return !failed && !hasChanges;
  }
  if (entry.type === 'meta' && entry.hook_applied && entry.hook_applied.length > 0) {
    return !entry.hook_applied.some(isFailedHook);
  }
  return false;
}

function shortCmd(summary: string): string {
  return summary.trim().split(/\s+/).slice(0, 2).join(' ');
}

function HookRows({ entryId, hooks, inspect }: { entryId: string; hooks: HookApplied[]; inspect?: InspectEntry }) {
  const messages = useT();
  const t = messages.turnStream;
  const slotLabels = messages.porthole.slotShort;

  return (
    <>
      {hooks.map((hook, i) => {
        const summary = ruleCommand(hook);
        const extraSummary = summary.startsWith(hook.ruleName) ? summary.slice(hook.ruleName.length).trim() : summary;
        return (
          <div key={i} className="sv-step" data-testid="hook-applied-row" data-trace-id={entryId + '/' + hook.ruleId}>
            <InspectLink id={entryId} hook={hook} inspect={inspect} label={hook.kind === 'run' ? t.kindRule : t.kindHint} />
            <span className="sv-step-body" style={{ color: 'var(--sv-ink-muted)' }}>
              {hook.ruleName}
              {extraSummary && (
                <span className={hook.kind === 'run' ? 'sv-mono' : undefined} style={{ color: 'var(--sv-ink-subtle)' }}>
                  {'　'}
                  {extraSummary}
                </span>
              )}
            </span>
            <span className="sv-step-side sv-num">
              {hook.kind === 'run' && hook.exitCode !== undefined
                ? `exit ${hook.exitCode}${hook.durationMs ? ` · ${formatDurationMs(hook.durationMs)}` : ''}`
                : slotLabels[hook.slot]}
            </span>
          </div>
        );
      })}
    </>
  );
}

// Keep only user interaction state, never offscreen DOM or a second copy of output.
type OutputPositions = Map<string, { top: number; left: number }>;

function ToolOutput({ id, text, positions }: { id: string; text: string; positions?: OutputPositions }) {
  const restore = useCallback((pre: HTMLPreElement | null) => {
    if (!pre || !positions) return;
    const pos = positions.get(id);
    if (pos) {
      pre.scrollTop = pos.top;
      pre.scrollLeft = pos.left;
    }
    return () => {
      const { scrollTop: top, scrollLeft: left } = pre;
      if (top || left) positions.set(id, { top, left });
      else positions.delete(id);
    };
  }, [id, positions]);
  return <pre ref={restore} className="sv-step-detail m-0 text-[11.5px] overflow-x-auto max-h-36">{text}</pre>;
}

type Disclosure = { open: boolean; setOpen: (open: boolean) => void };

// JSONL v1 can contain old external-agent snapshots, including incomplete approvals.
// They are inert history. Render log fragments as plain text, never as new controls.
function ArchivedTrack({ track, open, setOpen }: { track: PeerTrackUpdate } & Disclosure) {
  const t = useT().turnStream;
  const status = track.status === 'done' ? t.peerDone : track.status === 'cancelled' ? t.peerStopped : t.uncertain;
  return (
    <details className="sv-legacy-track mt-3 text-[13px]" open={open}>
      {/* A native toggle event can arrive after the row has already unmounted. */}
      <summary onClick={e => { e.preventDefault(); setOpen(!open); }}>
        {t.archivedTrack(track.peerName)} · {status} · {formatElapsed(track.elapsedSecs)}
      </summary>
      <div className="sv-step-detail">
        <div>{track.handoffSummary} · {track.handoffDir}</div>
        <div>{track.progressText}</div>
        {track.pendingConfirmLabel && <div>{track.pendingConfirmLabel}</div>}
        <div>{t.usage(formatPeerUsage(track.usage))}</div>
        <div className="sv-mono">{track.logs.join('\n')}</div>
      </div>
    </details>
  );
}

function ChangeCards({
  changes,
  entryId,
  open: showExternalList,
  setOpen,
  onOpenDiff,
  onUndoTurn,
  onNotify,
}: Disclosure & {
  changes: FileChangeItem[];
  entryId: string;
  onOpenDiff: (change: FileChangeItem) => void;
  onUndoTurn: (entryId: string) => void;
  onNotify: (msg: string) => void;
}) {
  const t = useT().turnStream;
  const svChanges = changes.filter((c) => c.source === 'starvessel');
  const externalChanges = changes.filter((c) => c.source !== 'starvessel');
  const fromExec = externalChanges.some((c) => c.source === 'external_exec');
  const fromPeer = externalChanges.some((c) => c.source === 'external_peer');
  const externalOrigin = fromExec && fromPeer ? t.originExecAndPeer : fromPeer ? t.originPeer : 'exec';

  return (
    <div className="sv-steps mt-3">
      {svChanges.map((change) => (
        <div key={change.path} className="sv-step" data-testid="starvessel-change-card">
          <span className="sv-step-kind sv-mono">edit</span>
          <span className="sv-step-body sv-mono">
            {change.path}
            <span className="sv-tabular" style={{ color: 'var(--sv-ink-muted)' }}>
              {'　'}+{change.added} −{change.removed}
            </span>
            {change.reverted && <span style={{ color: 'var(--sv-ink-subtle)' }}>{'　'}{t.reverted}</span>}
          </span>
          <span className="sv-step-side">
            {change.diffPreview && (
              <button type="button" className="sv-link" onClick={() => onOpenDiff(change)}>
                Diff
              </button>
            )}
            <button type="button" className="sv-link" disabled={change.reverted} onClick={() => onUndoTurn(entryId)}>
              {change.reverted ? t.reverted : t.undo}
            </button>
          </span>
        </div>
      ))}

      {/* Honest external change disclosure — never pretends exec/peer edits are one-click undoable */}
      {externalChanges.length > 0 && (
        <div className="sv-step" data-testid="external-changes-row">
          <span className="sv-step-kind">{t.kindExternal}</span>
          <span className="sv-step-body" style={{ color: 'var(--sv-ink-muted)' }}>
            <span className="sv-mono">{externalChanges.map((c) => c.path).join(', ')}</span>
            {'　'}{t.externalNote(externalOrigin)}
          </span>
          <span className="sv-step-side">
            <button
              type="button"
              className="sv-link"
              aria-expanded={showExternalList}
              onClick={() => setOpen(!showExternalList)}
            >
              {showExternalList ? t.collapse : t.list}
            </button>
            <button
              type="button"
              className="sv-link sv-mono"
              onClick={() => onNotify(t.gitDiffHint)}
            >
              git diff
            </button>
          </span>
          {showExternalList && (
            <ul className="sv-step-detail m-0 p-0 list-none sv-mono text-[11.5px]">
              {externalChanges.map((c) => (
                <li key={c.path}>
                  {t.externalListItem(c.path, c.source === 'external_peer')}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

type RenderBlock =
  | { kind: 'entry'; id: string; entry: SessionEntry }
  | { kind: 'routine_group'; id: string; entries: SessionEntry[] };

export function TurnStream({
  ref,
  onInspectEntry,
  sessionId,
  entries,
  turns = indexTurns(entries),
  sessionJsonlPath,
  streamingEntryId,
  isRunning,
  selectedTurnIndex,
  lastUndoReport,
  scrollToBottomSignal = 0,
  openNotesSignal = 0,
  onDismissUndoReport,
  onSelectTurn,
  onForkFromEntry,
  onUndoTurn,
  onSaveSteerAsRule,
  onRecoverInput,
  onOpenDiff,
  onUpdateNotes,
  client,
  onNotify,
  onError,
}: TurnStreamProps) {
  const { turnStream: t, loopStage: stage } = useT();
  const [addingNote, setAddingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [editingNoteIdx, setEditingNoteIdx] = useState<number | null>(null);
  const [editingNoteText, setEditingNoteText] = useState('');
  const [expandedProcesses, setExpandedProcesses] = useState<Record<string, boolean>>({});
  const outputPositions = useMemo<OutputPositions>(() => new Map(), [sessionId]);
  const disclosure = (key: string): Disclosure => ({
    open: Boolean(expandedProcesses[key]),
    setOpen: open => setExpandedProcesses(prev => ({ ...prev, [key]: open })),
  });
  const [showScrollPill, setShowScrollPill] = useState(false);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const bottomSentinelRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const lastScrollTopRef = useRef(0);

  const { nodes, current: { notes } } = turns;
  const { renderBlocks, foldedCalls } = useMemo(() => {
    const blocks: RenderBlock[] = [];
    const foldedCalls = new Set<string>();
    for (const entry of entries) {
      if (entry.type === 'session_meta' || entry.type === 'notes') continue;
      if (entry.type === 'meta' && !entry.queued_kind && !entry.hook_applied?.length) continue;
      if (isRoutineStreamEntry(entry)) {
        const owner = nodes.get(entry.id)?.assistant;
        if (owner && entry.call_id) foldedCalls.add(owner.id + '/' + entry.call_id);
        const last = blocks[blocks.length - 1];
        const entryTurn = nodes.get(entry.id)?.number;
        if (last && last.kind === 'routine_group') {
          const groupTurn = nodes.get(last.entries[0].id)?.number;
          if (groupTurn === entryTurn) {
            last.entries.push(entry);
            continue;
          }
        }
        blocks.push({ kind: 'routine_group', id: entry.id, entries: [entry] });
      } else {
        blocks.push({ kind: 'entry', id: entry.id, entry });
      }
    }
    // Never allocate an estimated row for an assistant reduced to folded reads.
    const renderBlocks = blocks.filter(block => {
      if (block.kind !== 'entry' || block.entry.type !== 'assistant') return true;
      const e = block.entry;
      return !e.tool_calls || e.tool_calls.some(c => !foldedCalls.has(e.id + '/' + c.id))
        || e.text || e.thought?.summary || e.hook_applied?.length || e.changes?.length
        || e.peer_track || e.id === streamingEntryId;
    });
    return { renderBlocks, foldedCalls };
  }, [entries, nodes, streamingEntryId]);

  const { list, indices, enabled, update, reveal, tail } = useTurnWindow(
    renderBlocks, sessionId, scrollerRef, pinnedToBottomRef, lastScrollTopRef,
  );

  useImperativeHandle(ref, () => ({
    reveal(requestedId, hookId) {
      let entryId = requestedId;
      const index = renderBlocks.findIndex(block => {
        if (block.kind === 'entry') return block.id === requestedId;
        // A request consisting only of folded calls has no standalone row.
        const target = block.entries.find(e => e.id === requestedId
          || (e.type === 'tool_result' && nodes.get(e.id)?.assistant?.id === requestedId));
        if (target) entryId = target.id;
        return Boolean(target);
      });
      if (index < 0) return;
      const block = renderBlocks[index];
      const key = block.kind === 'routine_group' ? block.id : hookId ? entryId : null;
      pinnedToBottomRef.current = false;
      programmaticScrollRef.current = false;
      if (key) setExpandedProcesses(prev => ({ ...prev, [key]: true }));
      reveal(index, () => {
        const root = scrollerRef.current;
        if (!root) return;
        const id = hookId ? entryId + '/' + hookId : entryId;
        const el = root.querySelector<HTMLElement>(`[data-trace-id="${CSS.escape(id)}"]`)
          ?? root.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(entryId)}"]`);
        if (!el) return;
        // Position after expansion, before the resize observer can re-pin the
        // old bottom during a smooth scroll (also happens on short lists).
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        lastScrollTopRef.current = root.scrollTop;
        // An already visible target may never emit a scroll event.
        const atTail = isNearBottom(root.scrollTop, root.clientHeight, root.scrollHeight);
        pinnedToBottomRef.current = atTail;
        setShowScrollPill(!atTail);
        el.querySelector<HTMLElement>('.sv-inspect-link')?.focus({ preventScroll: true });
      });
    },
  }), [renderBlocks, nodes, reveal]);

  const scrollToBottomInstant = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
    lastScrollTopRef.current = scroller.scrollTop;
  }, []);

  useLayoutEffect(() => {
    setExpandedProcesses(prev => Object.keys(prev).length ? {} : prev);
  }, [sessionId]);

  // Re-pin to bottom on session switch or explicit send signal
  useLayoutEffect(() => {
    pinnedToBottomRef.current = true;
    programmaticScrollRef.current = false;
    setShowScrollPill(false);
    tail();
    scrollToBottomInstant();
  }, [sessionId, scrollToBottomSignal, scrollToBottomInstant, tail]);

  // Open inline notes editor when triggered from Composer `让 AI 记住` button
  useEffect(() => {
    if (openNotesSignal <= 0) return;
    setAddingNote(true);
    pinnedToBottomRef.current = false;
    const scroller = scrollerRef.current;
    if (scroller) {
      programmaticScrollRef.current = false;
      scroller.scrollTo({ top: 0, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }
  }, [openNotesSignal]);

  // Auto-follow content growth whenever `pinnedToBottomRef` is locked. Never fights manual scroll-up.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      if (pinnedToBottomRef.current && !enabled) {
        scroller.scrollTop = scroller.scrollHeight;
        lastScrollTopRef.current = scroller.scrollTop;
        setShowScrollPill(false);
      } else if (scroller.scrollHeight <= scroller.clientHeight + SCROLL_PIN_THRESHOLD_PX) {
        pinnedToBottomRef.current = true;
        setShowScrollPill(false);
      }
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [enabled]);

  // Secondary bottom sentinel observer to clear floating pill reliably across Chromium & WKWebView
  useEffect(() => {
    const scroller = scrollerRef.current;
    const sentinel = bottomSentinelRef.current;
    if (!scroller || !sentinel || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (ioEntries) => {
        const first = ioEntries[0];
        if (!first) return;
        if (first.isIntersecting && isNearBottom(scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight, 1)) {
          programmaticScrollRef.current = false;
          pinnedToBottomRef.current = true;
          setShowScrollPill(false);
        }
      },
      { root: scroller, rootMargin: `0px 0px ${SCROLL_PIN_THRESHOLD_PX}px 0px`, threshold: 0 },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, []);

  const handleScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const curTop = scroller.scrollTop;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = curTop;

    const action = shouldUnpinAutoFollow({
      scrollTop: curTop,
      prevScrollTop: prevTop,
      clientHeight: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
      isProgrammaticScroll: programmaticScrollRef.current,
      // Pause on the first upward step even if the next chunk adds a line
      // before the wheel has travelled the normal re-attach distance.
      threshold: curTop < prevTop && !programmaticScrollRef.current ? 1 : SCROLL_PIN_THRESHOLD_PX,
    });
    if (action === 'pin') {
      programmaticScrollRef.current = false;
      pinnedToBottomRef.current = true;
      setShowScrollPill(false);
    } else if (action === 'unpin') {
      pinnedToBottomRef.current = false;
      setShowScrollPill(true);
    }
    update();
  }, [update]);

  const handleUserScrollInterrupt = useCallback(() => {
    programmaticScrollRef.current = false;
  }, []);

  const handleJumpToLatest = useCallback(() => {
    const scroller = scrollerRef.current;
    pinnedToBottomRef.current = true;
    programmaticScrollRef.current = true;
    setShowScrollPill(false);
    if (!scroller) return;
    if (enabled) {
      tail();
      scrollToBottomInstant();
      return;
    }
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({
      top: scroller.scrollHeight,
      behavior: prefersReduced ? 'auto' : 'smooth',
    });
  }, [enabled, tail, scrollToBottomInstant]);

  const handleAddNote = () => {
    const trimmed = noteDraft.trim();
    if (!trimmed) {
      setAddingNote(false);
      return;
    }
    onUpdateNotes([...notes, trimmed]);
    setNoteDraft('');
    setAddingNote(false);
  };

  const handleSaveEditedNote = (idx: number) => {
    const trimmed = editingNoteText.trim();
    if (!trimmed) {
      onUpdateNotes(notes.filter((_, i) => i !== idx));
    } else {
      onUpdateNotes(notes.map((item, i) => (i === idx ? trimmed : item)));
    }
    setEditingNoteIdx(null);
    setEditingNoteText('');
  };

  const handleRemoveNote = (idx: number) => {
    onUpdateNotes(notes.filter((_, i) => i !== idx));
    if (editingNoteIdx === idx) {
      setEditingNoteIdx(null);
      setEditingNoteText('');
    }
  };

  const renderToolResultStep = (entry: SessionEntry, copying: boolean) => {
    const failed = entry.ok === false || entry.interrupted || entry.uncertain;
    return (
      <div key={entry.id} className="sv-step" data-testid="tool-result-row" data-trace-id={entry.id}>
        <InspectLink id={entry.id} inspect={onInspectEntry} label={entry.tool_name ?? t.toolFallback} />
        <span className="sv-step-body" style={{ color: 'var(--sv-ink-muted)' }}>
          {failed && (
            <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              {entry.uncertain ? t.uncertain : entry.interrupted ? t.interrupted : entry.skipped ? stage.skipped : t.failed}
              {'　'}
            </span>
          )}
          {entry.summary}
        </span>
        <span className="sv-step-side">
          {entry.duration_ms !== undefined && <span className="sv-num">{entry.duration_ms}ms</span>}
          {entry.blob && (
            <button
              type="button"
              className="sv-link inline-flex items-center gap-1"
              onClick={(e) => {
                e.stopPropagation();
                const target = resolveBlobPath(sessionJsonlPath, entry.blob!);
                void client.host
                  .revealPath(target)
                  .then(() => onNotify(t.blobRevealed(target)))
                  .catch((err: unknown) =>
                    onError
                      ? onError(err, t.blobRevealFailed)
                      : onNotify(t.blobRevealFailed),
                  );
              }}
            >
              <FileText size={11} aria-hidden="true" />
              {t.fullOutput}
            </button>
          )}
        </span>
        {entry.output && entry.output !== entry.summary && (
          <ToolOutput id={entry.id} text={entry.output} positions={copying ? undefined : outputPositions} />
        )}
      </div>
    );
  };

  const showNotesBar = notes.length > 0 || addingNote;

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={scrollerRef}
        data-testid="turn-stream-scroller"
        className="sv-scroll sv-turn-scroller flex-1 min-h-0 px-7 pt-5 pb-10"
        style={enabled ? { overflowAnchor: 'none' } : undefined}
        onScroll={handleScroll}
        onWheel={handleUserScrollInterrupt}
        onTouchStart={handleUserScrollInterrupt}
        onPointerDown={handleUserScrollInterrupt}
      >
        <div ref={contentRef} className="max-w-[800px] mx-auto flex flex-col">
          {/* Session notes line — shown quietly only when notes exist or one is being added */}
          {showNotesBar && (
            <section
              aria-label={t.notesAria}
              data-testid="pinned-notes-bar"
              className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pb-3 mb-4 border-b text-[13px]"
              style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink)' }}
            >
              <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--sv-ink-muted)' }}>
                <Pin size={12} aria-hidden="true" style={{ flexShrink: 0 }} />
                <span>{t.notesTitle}</span>
              </span>
              {notes.map((item, idx) =>
                editingNoteIdx === idx ? (
                  <span key={`edit-${idx}`} className="inline-flex items-center">
                    <label htmlFor={`sv-edit-note-${idx}`} className="sv-sr-only">
                      {t.editNoteLabel}
                    </label>
                    <input
                      id={`sv-edit-note-${idx}`}
                      type="text"
                      value={editingNoteText}
                      onChange={(e) => setEditingNoteText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                          handleSaveEditedNote(idx);
                        } else if (e.key === 'Escape') {
                          setEditingNoteIdx(null);
                        }
                      }}
                      onBlur={() => handleSaveEditedNote(idx)}
                      className="sv-input-line"
                      style={{ blockSize: 24, inlineSize: 220 }}
                      autoFocus
                    />
                  </span>
                ) : (
                  <span key={`${item}-${idx}`} className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNoteIdx(idx);
                        setEditingNoteText(item);
                      }}
                      title={t.editNoteTitle}
                      className="bg-transparent border-0 p-0 text-inherit cursor-pointer"
                      style={{ fontWeight: 600 }}
                    >
                      {item}
                    </button>
                    <button
                      type="button"
                      aria-label={t.removeNote(item)}
                      onClick={() => handleRemoveNote(idx)}
                      className="inline-flex items-center justify-center w-5 h-5 bg-transparent border-0 p-0 cursor-pointer"
                      style={{ color: 'var(--sv-ink-subtle)' }}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                ),
              )}
              {addingNote ? (
                <span className="inline-flex items-center gap-3 flex-1 min-w-[260px]">
                  <label htmlFor="sv-new-note" className="sv-sr-only">
                    {t.newNoteLabel}
                  </label>
                  <input
                    id="sv-new-note"
                    data-testid="new-note-input"
                    type="text"
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                        handleAddNote();
                      } else if (e.key === 'Escape') {
                        setAddingNote(false);
                      }
                    }}
                    placeholder={t.notePlaceholder}
                    className="sv-input-line"
                    style={{ blockSize: 24 }}
                    autoFocus
                  />
                  <button type="button" className="sv-link" data-strong="true" onClick={handleAddNote}>
                    {t.add}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  data-testid="add-note-btn"
                  className="sv-link inline-flex items-center gap-1"
                  onClick={() => setAddingNote(true)}
                >
                  <Plus size={12} aria-hidden="true" />
                  {t.addNote}
                </button>
              )}
            </section>
          )}

          {/* Honest undo report */}
          {lastUndoReport && (
            <section
              data-testid="undo-report-banner"
              aria-label={t.undoReportAria}
              className="sv-card mb-4 pl-4 pr-2 py-2.5 text-[13px] grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 items-start"
            >
              <div className="flex flex-col gap-1 min-w-0">
                <span style={{ fontWeight: 600 }}>{t.undoReportTitle}</span>
                <span style={{ color: 'var(--sv-ink-muted)' }}>
                  {t.restoredFiles(lastUndoReport.restoredFiles.length)}{'　'}
                  <span className="sv-mono text-xs" style={{ color: 'var(--sv-ink)' }}>
                    {lastUndoReport.restoredFiles.join(', ') || t.none}
                  </span>
                </span>
                <span style={{ color: 'var(--sv-ink-muted)' }}>
                  {t.skippedExternal(lastUndoReport.skippedExternal.length)}{'　'}
                  <span className="sv-mono text-xs">{lastUndoReport.skippedExternal.join(', ') || t.none}</span>
                </span>
              </div>
              <button
                type="button"
                className="sv-btn sv-btn-ghost sv-btn-icon"
                aria-label={t.closeUndoReport}
                onClick={onDismissUndoReport}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </section>
          )}

          {/* Editorial turn stream: 48px mono turn rail, questions in 600, routine process collapsed to 1 quiet line */}
          <TurnList ref={list} indices={indices}>
            {(blockIdx, copying) => {
              const block = renderBlocks[blockIdx];
              const item = {
                'data-entry-id': block.id,
                'aria-posinset': blockIdx + 1,
                'aria-setsize': renderBlocks.length,
              };
              if (block.kind === 'routine_group') {
                const first = block.entries[0];
                const resolvedTurn = nodes.get(first.id)?.number;
                const open = Boolean(expandedProcesses[block.id]);
                const toolEntries = block.entries.filter((e) => e.type === 'tool_result');
                const hookList = block.entries.flatMap((e) => e.hook_applied ?? []);
                const runHooks = hookList.filter((h) => h.kind === 'run');
                const hintHooks = hookList.filter((h) => h.kind !== 'run');
                const totalMs =
                  toolEntries.reduce((sum, e) => sum + (e.duration_ms ?? 0), 0) +
                  runHooks.reduce((sum, h) => sum + (h.durationMs ?? 0), 0);

                const parts: string[] = [];
                if (toolEntries.length === 1 && hookList.length === 0) {
                  const only = toolEntries[0];
                  parts.push(`${only.tool_name ?? t.toolFallback}${only.summary ? ` · ${only.summary}` : ''}`);
                } else if (toolEntries.length > 0) {
                  parts.push(t.processTools(toolEntries.length));
                }
                if (runHooks.length > 0) {
                  parts.push(t.processRuleRun(shortCmd(ruleCommand(runHooks[0]) || runHooks[0].ruleName)));
                }
                if (hintHooks.length > 0) {
                  parts.push(t.processRuleHints(hintHooks.length));
                }

                return (
                  <li
                    key={block.id}
                    {...item}
                    className="sv-turn-row mt-2.5"
                    onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                  >
                    <span aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="process-summary-toggle"
                          aria-expanded={open}
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedProcesses((prev) => ({ ...prev, [block.id]: !open }));
                          }}
                          className="sv-process-summary"
                        >
                          {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                          <span className="truncate">{parts.join(' · ')}</span>
                          {totalMs > 0 && <span className="sv-num shrink-0">({formatDurationMs(totalMs)})</span>}
                        </button>
                        {onInspectEntry && (
                          <button type="button" className="sv-link sv-step-jump" data-testid="inspect-chat-step"
                            title={stage.inspect} aria-label={stage.inspect + ' · ' + parts.join(' · ')}
                            onClick={e => { e.stopPropagation(); onInspectEntry({ entryId: first.id }); }}>
                            <ArrowUpRight size={13} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      {open && (
                        <div className="sv-steps mt-1.5">
                          {block.entries.map((item) =>
                            item.type === 'tool_result' ? (
                              renderToolResultStep(item, copying)
                            ) : item.hook_applied ? (
                              <HookRows inspect={onInspectEntry} key={item.id} entryId={item.id} hooks={item.hook_applied} />
                            ) : null,
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              }

              const entry = block.entry;
              const resolvedTurn = nodes.get(entry.id)?.number;
              const turnNum = resolvedTurn ? String(resolvedTurn).padStart(2, '0') : '··';
              const isSelected = resolvedTurn !== undefined && resolvedTurn === selectedTurnIndex;
              const undoTargetTurnId = nodes.get(entry.id)?.user?.id ?? entry.id;

              if (entry.type === 'user') {
                if (copying && !entry.branch_label) return [turnNum, entry.text, t.fork].join('\n');
                return (
                  <li
                    key={entry.id}
                    {...item}
                    className="sv-turn-row group"
                    style={{ marginBlockStart: blockIdx === 0 ? 0 : 28 }}
                    onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                  >
                    <button
                      type="button"
                      className="sv-turn-no"
                      data-selected={isSelected ? 'true' : 'false'}
                      aria-label={t.selectTurn(turnNum)}
                      title={t.selectTurn(turnNum)}
                      onClick={onInspectEntry && (e => {
                        e.stopPropagation();
                        onInspectEntry({ entryId: entry.id });
                      })}
                    >
                      {turnNum}
                    </button>
                    <div className="flex items-baseline justify-between gap-4 min-w-0">
                      <p className="sv-turn-ask min-w-0 flex-1">{entry.text}</p>
                      <div className="flex items-baseline gap-3 shrink-0 text-xs">
                        {entry.branch_label && (
                          <span style={{ color: 'var(--sv-ink-muted)' }}>⑂ {entry.branch_label}</span>
                        )}
                        <button
                          type="button"
                          className="sv-link inline-flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                          onClick={(e) => {
                            e.stopPropagation();
                            onForkFromEntry(entry.id);
                          }}
                          title={t.forkTitle}
                        >
                          <GitBranch size={12} aria-hidden="true" />
                          {t.fork}
                        </button>
                      </div>
                    </div>
                  </li>
                );
              }

              const unsent = entry.type === 'meta' && entry.queued_kind;
              const feedback = entry.type === 'feedback';
              if (unsent || feedback || entry.type === 'steer' || entry.type === 'follow_up') {
                return (
                  <li key={entry.id} {...item} className="sv-turn-row mt-3">
                    <span aria-hidden="true" />
                    <div className="sv-steps">
                      <div className="sv-step">
                        <span className="sv-step-kind" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                          {unsent ? (entry.interrupted ? t.interruptedInput : t.cancelledInput)
                            : feedback ? t.kindHint : entry.type === 'steer' ? t.kindSteer : t.kindFollowUp}
                        </span>
                        <span className="sv-step-body">{entry.text}</span>
                        <span className="sv-step-side">
                          {unsent ? (
                            <button type="button" className="sv-link" onClick={() => onRecoverInput?.(entry.text ?? '')}>
                              {t.recoverInput}
                            </button>
                          ) : entry.type === 'steer' && (
                            <button type="button" className="sv-link" onClick={() => onSaveSteerAsRule(entry.text ?? '')}>
                              {t.saveAsRule}
                            </button>
                          )}
                        </span>
                      </div>
                    </div>
                  </li>
                );
              }

              if (entry.type === 'tool_result') {
                // Non-routine tool_result (failed / interrupted / uncertain / has file changes): always directly visible
                return (
                  <li
                    key={entry.id}
                    {...item}
                    className="sv-turn-row mt-3"
                    onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                  >
                    <span aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="sv-steps">{renderToolResultStep(entry, copying)}</div>
                      {entry.changes && entry.changes.length > 0 && (
                        <ChangeCards
                          {...disclosure('changes/' + entry.id)}
                          changes={entry.changes}
                          entryId={undoTargetTurnId}
                          onOpenDiff={onOpenDiff}
                          onUndoTurn={onUndoTurn}
                          onNotify={onNotify}
                        />
                      )}
                    </div>
                  </li>
                );
              }

              if (entry.type === 'meta' && entry.hook_applied && entry.hook_applied.length > 0) {
                return (
                  <li key={entry.id} {...item} className="sv-turn-row mt-3">
                    <span aria-hidden="true" />
                    <div className="sv-steps">
                      <HookRows inspect={onInspectEntry} entryId={entry.id} hooks={entry.hook_applied} />
                    </div>
                  </li>
                );
              }

              // Assistant entry
              const isStreamingThis = streamingEntryId === entry.id;
              const allHooks = entry.hook_applied ?? [];
              const failedHooks = allHooks.filter(isFailedHook);
              const routineHooks = allHooks.filter((h) => !isFailedHook(h));
              const hasThought = Boolean(entry.thought?.summary);
              const hasRoutineProcess = hasThought || routineHooks.length > 0;
              const liveThinking = isStreamingThis && !entry.text && hasThought;
              const processOpen = expandedProcesses[entry.id] ?? liveThinking;

              const summaryParts: string[] = [];
              if (hasThought) summaryParts.push(t.kindThinking);
              const runHooks = routineHooks.filter((h) => h.kind === 'run');
              const hintHooks = routineHooks.filter((h) => h.kind !== 'run');
              if (runHooks.length > 0) {
                summaryParts.push(t.processRuleRun(shortCmd(ruleCommand(runHooks[0]) || runHooks[0].ruleName)));
              }
              if (hintHooks.length > 0) {
                summaryParts.push(t.processRuleHints(hintHooks.length));
              }
              const hookMs = runHooks.reduce((sum, h) => sum + (h.durationMs ?? 0), 0);
              const calls = entry.tool_calls?.filter(c => !foldedCalls.has(entry.id + '/' + c.id));

              // Avoid a temporary React tree for plain replies on large copies.
              // Formatted text, links and disclosures still use the visible UI.
              if (copying && !isStreamingThis && !allHooks.length && !hasThought && !calls?.length
                && !entry.changes?.length && !entry.peer_track && entry.text
                && !/[\r\n`*#>]|\]\(|^\s*(?:[-+]|\d+\.)\s/.test(entry.text)) return entry.text;

              return (
                <li
                  key={entry.id}
                  {...item}
                  className="sv-turn-row mt-2.5"
                  onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                >
                  <span aria-hidden="true" />

                  <div className="min-w-0">
                    {/* Settled routine steps (thinking + passing hooks) fold into 1 quiet disclosure line */}
                    {hasRoutineProcess && (
                      <div className="mb-2">
                        <button
                          type="button"
                          data-testid="process-summary-toggle"
                          aria-expanded={processOpen}
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedProcesses((prev) => ({ ...prev, [entry.id]: !processOpen }));
                          }}
                          className="sv-process-summary"
                        >
                          {processOpen ? (
                            <ChevronDown size={12} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={12} aria-hidden="true" />
                          )}
                          <span className="truncate">{summaryParts.join(' · ')}</span>
                          {hookMs > 0 && <span className="sv-num shrink-0">({formatDurationMs(hookMs)})</span>}
                        </button>

                        {processOpen && (
                          <div className="sv-steps mt-1.5 mb-2">
                            {entry.thought?.summary && (
                              <div className="sv-step">
                                <span className="sv-step-kind">{t.kindThinking}</span>
                                <span className="sv-step-body" style={{ color: 'var(--sv-ink-muted)' }}>
                                  {t.thoughtSummary(entry.thought.summary.length)}
                                </span>
                                <span className="sv-step-side" />
                                <div className="sv-step-detail">{entry.thought.summary}</div>
                              </div>
                            )}
                            {routineHooks.length > 0 && <HookRows inspect={onInspectEntry} entryId={entry.id} hooks={routineHooks} />}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Failed hooks are never hidden behind a disclosure */}
                    {failedHooks.length > 0 && (
                      <div className="sv-steps mb-3">
                        <HookRows inspect={onInspectEntry} entryId={entry.id} hooks={failedHooks} />
                      </div>
                    )}

                    {/* Safe incremental Markdown body */}
                    {entry.text && (
                      <MarkdownBlocks
                        text={entry.text}
                        streaming={isStreamingThis}
                        client={client}
                        onNotify={onNotify}
                      />
                    )}

                    {/* Proposed tool calls */}
                    {calls && calls.length > 0 && (
                      <div className="sv-steps mt-3">
                        {calls.map((tc) => (
                          <div key={tc.id} className="sv-step">
                            <InspectLink id={entry.id} callId={tc.id} inspect={onInspectEntry} label={tc.name} />
                            <span className="sv-step-body sv-mono">{describeToolArgs(tc.args ?? {})}</span>
                            <span className="sv-step-side" />
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Honest file change rows — ALWAYS directly visible */}
                    {entry.changes && entry.changes.length > 0 && (
                      <ChangeCards
                        {...disclosure('changes/' + entry.id)}
                        changes={entry.changes}
                        entryId={undoTargetTurnId}
                        onOpenDiff={onOpenDiff}
                        onUndoTurn={onUndoTurn}
                        onNotify={onNotify}
                      />
                    )}

                    {/* External collaborator sub-track — ALWAYS directly visible */}
                    {entry.peer_track && <ArchivedTrack track={entry.peer_track} {...disclosure('track/' + entry.id)} />}

                    {isStreamingThis && (
                      <div className="flex items-center gap-2 pt-3 text-[13px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                        <span
                          className="inline-block w-[7px] h-[15px] shrink-0"
                          style={{ backgroundColor: 'var(--sv-ink)' }}
                          aria-hidden="true"
                        />
                        <span>{t.generating}</span>
                      </div>
                    )}
                  </div>
                </li>
              );
            }}
          </TurnList>

          {/* Bottom sentinel for IntersectionObserver auto-follow */}
          <div ref={bottomSentinelRef} className="h-px w-full shrink-0" aria-hidden="true" />
        </div>
      </div>

      {/* Floating back-to-latest capsule — appears ONLY when the user scrolls up away from the bottom */}
      {showScrollPill && (
        <div className="sv-scroll-pill-wrap">
          <button
            type="button"
            data-testid="scroll-to-bottom-btn"
            className="sv-scroll-pill"
            onClick={handleJumpToLatest}
          >
            {isRunning && <span className="sv-mark" data-kind="run" aria-hidden="true" />}
            <span>{isRunning ? t.generatingPrefix : ''}</span>
            <ArrowDown size={12} aria-hidden="true" />
            <span>{t.backToLatest}</span>
          </button>
        </div>
      )}
    </div>
  );
}
