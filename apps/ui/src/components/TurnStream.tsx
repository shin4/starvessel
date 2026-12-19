import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ChevronDown,
  ChevronRight,
  FileText,
  GitBranch,
  Pin,
  Plus,
  RotateCcw,
  Square,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { CoreClient, FileChangeItem, PeerTrackUpdate, SessionEntry, UndoReport } from '../core/client';
import {
  SCROLL_PIN_THRESHOLD_PX,
  computeTurnNumbers,
  findEnclosingUserTurnId,
  getLatestNotes,
  resolveBlobPath,
  shouldUnpinAutoFollow,
} from '../core/stream-reducer';
import { MarkdownBlocks } from './MarkdownBlocks';
import { RememberPrinciplePopover, useRememberTipController } from './RememberPrinciplePopover';

export interface TurnStreamProps {
  sessionId: string;
  entries: SessionEntry[];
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
  onSaveSteerAsRule: (text: string) => void;
  onOpenDiff: (change: FileChangeItem) => void;
  onUpdateNotes: (notes: string[]) => void;
  onPeerAction: (track: PeerTrackUpdate, action: 'confirm' | 'stop') => void;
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
  switch (usage.kind) {
    case 'exact':
      return `输入 ${usage.inputTokens.toLocaleString()} · 输出 ${usage.outputTokens.toLocaleString()} tokens`;
    case 'external_subscription':
      return `外部订阅计费（${usage.label}）`;
    case 'unknown':
      return '外部引擎未上报（不伪装为 $0）';
  }
}

function PeerSubTrackCard({
  track,
  onAction,
}: {
  track: PeerTrackUpdate;
  onAction: (track: PeerTrackUpdate, action: 'confirm' | 'stop') => void;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <section
      aria-label={`${track.peerName} 外部协同子轨`}
      className="mt-2.5 sv-card-indigo px-3.5 py-2.5 space-y-1.5"
      data-testid="peer-subtrack-card"
    >
      {/* Header row — Indigo reserved exclusively for Direction-B external peers */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="sv-mono text-xs px-1.5 py-0.5 rounded-[4px]"
            style={{
              backgroundColor: 'var(--sv-card)',
              color: 'var(--sv-indigo-ink)',
              border: '1px solid var(--sv-indigo-border)',
              fontWeight: 600,
            }}
          >
            ◈ {track.peerName}
          </span>
          <span className="sv-mono sv-tabular text-xs" style={{ color: 'var(--sv-ink-muted)' }}>
            {track.status === 'running'
              ? `进行中 ${formatElapsed(track.elapsedSecs)}`
              : track.status === 'needs_confirm'
                ? `等待确认 ${formatElapsed(track.elapsedSecs)}`
                : track.status === 'done'
                  ? '已完成'
                  : '已停止'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="sv-btn text-xs"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? '收起' : '展开'}
          </button>
          {(track.status === 'running' || track.status === 'needs_confirm') && (
            <button
              type="button"
              className="sv-btn text-xs"
              onClick={() => onAction(track, 'stop')}
            >
              <Square size={11} aria-hidden="true" />
              停止
            </button>
          )}
        </div>
      </div>

      {/* Compact 3-line body (Blueprint View B) */}
      <div className="grid grid-cols-[54px_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
        <span style={{ color: 'var(--sv-ink-subtle)' }}>任务</span>
        <span className="truncate" style={{ color: 'var(--sv-ink)' }}>
          {track.handoffSummary}
        </span>

        <span style={{ color: 'var(--sv-ink-subtle)' }}>进度</span>
        <span className="sv-tabular" style={{ color: 'var(--sv-ink-muted)' }}>
          {track.progressText}
        </span>

        {track.pendingConfirmLabel && (
          <>
            <span style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}>等待确认</span>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span style={{ color: 'var(--sv-ink)' }}>{track.pendingConfirmLabel}</span>
              <button
                type="button"
                className="sv-btn sv-btn-amber text-xs"
                onClick={() => onAction(track, 'confirm')}
              >
                去处理 ↵
              </button>
            </div>
          </>
        )}
      </div>

      {expanded && (
        <div
          className="mt-2 pt-2 border-t space-y-1.5 text-xs"
          style={{ borderColor: 'var(--sv-indigo-border)' }}
        >
          <div className="flex items-center justify-between gap-2" style={{ color: 'var(--sv-ink-subtle)' }}>
            <span>用量：{formatPeerUsage(track.usage)}</span>
            <span className="sv-mono">{track.handoffDir}</span>
          </div>
          <ul className="m-0 pl-4 space-y-0.5 sv-mono text-[11px]" style={{ color: 'var(--sv-ink-muted)' }}>
            {track.logs.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ChangeCards({
  changes,
  entryId,
  onOpenDiff,
  onUndoTurn,
  onNotify,
}: {
  changes: FileChangeItem[];
  entryId: string;
  onOpenDiff: (change: FileChangeItem) => void;
  onUndoTurn: (entryId: string) => void;
  onNotify: (msg: string) => void;
}) {
  const svChanges = changes.filter((c) => c.source === 'starvessel');
  const externalChanges = changes.filter((c) => c.source !== 'starvessel');
  const [showExternalList, setShowExternalList] = useState(false);

  return (
    <div className="mt-2.5 space-y-1.5">
      {svChanges.map((change) => (
        <div
          key={change.path}
          className="sv-card px-3 py-2 flex flex-wrap items-center justify-between gap-2"
          data-testid="starvessel-change-card"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="sv-mono text-[11px] px-1.5 py-0.5 rounded-[4px]"
              style={{
                backgroundColor: 'var(--sv-surface)',
                color: 'var(--sv-ink-muted)',
                border: '1px solid var(--sv-border)',
              }}
            >
              {change.path.split('.').pop()?.toUpperCase() ?? 'FILE'}
            </span>
            <span className="sv-mono text-xs truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              {change.path}
            </span>
            <span className="sv-mono sv-tabular text-xs" style={{ color: 'var(--sv-ok)' }}>
              +{change.added}
            </span>
            <span className="sv-mono sv-tabular text-xs" style={{ color: 'var(--sv-danger)' }}>
              -{change.removed}
            </span>
            {change.reverted && (
              <span className="text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
                · 已撤回
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {change.diffPreview && (
              <button type="button" className="sv-btn text-xs" onClick={() => onOpenDiff(change)}>
                Diff
              </button>
            )}
            <button
              type="button"
              className="sv-btn text-xs"
              disabled={change.reverted}
              onClick={() => onUndoTurn(entryId)}
            >
              <RotateCcw size={12} aria-hidden="true" />
              {change.reverted ? '已撤回' : '撤回'}
            </button>
          </div>
        </div>
      ))}

      {/* Honest external change disclosure — never pretends exec/peer edits are one-click undoable */}
      {externalChanges.length > 0 && (
        <div
          className="px-3 py-1.5 rounded-[4px] border text-xs space-y-1"
          style={{
            backgroundColor: 'var(--sv-surface)',
            borderColor: 'var(--sv-border)',
            color: 'var(--sv-ink-muted)',
          }}
          data-testid="external-changes-row"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <Terminal size={12} aria-hidden="true" />
              <span>
                外部改动 · 不可撤回：
                <span className="sv-mono">{externalChanges.map((c) => c.path).join(', ')}</span>
              </span>
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="sv-btn sv-btn-ghost text-xs"
                onClick={() => setShowExternalList((v) => !v)}
              >
                {showExternalList ? '收起' : '列表'}
              </button>
              <button
                type="button"
                className="sv-btn sv-btn-ghost text-xs"
                onClick={() => onNotify('请在终端执行 git diff 审阅外部命令改动')}
              >
                git diff
              </button>
            </div>
          </div>
          {showExternalList && (
            <ul className="m-0 pl-5 sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
              {externalChanges.map((c) => (
                <li key={c.path}>
                  {c.path} ({c.source === 'external_peer' ? '外部 Peer' : 'exec'})
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function TurnStream({
  sessionId,
  entries,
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
  onOpenDiff,
  onUpdateNotes,
  onPeerAction,
  client,
  onNotify,
  onError,
}: TurnStreamProps) {
  const [addingNote, setAddingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [editingNoteIdx, setEditingNoteIdx] = useState<number | null>(null);
  const [editingNoteText, setEditingNoteText] = useState('');
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [showScrollPill, setShowScrollPill] = useState(false);
  const barRememberTip = useRememberTipController({ openOnClick: true });

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const bottomSentinelRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const lastScrollTopRef = useRef(0);

  const notes = useMemo(() => getLatestNotes(entries), [entries]);
  const turnNumbers = useMemo(() => computeTurnNumbers(entries), [entries]);
  const visibleEntries = useMemo(
    () =>
      entries.filter((e) => {
        if (e.type === 'session_meta' || e.type === 'notes') return false;
        if (e.type === 'meta') return Boolean(e.hook_applied && e.hook_applied.length > 0);
        return true;
      }),
    [entries],
  );

  const scrollToBottomInstant = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
    lastScrollTopRef.current = scroller.scrollTop;
  }, []);

  // Re-pin to bottom on session switch or explicit send signal
  useEffect(() => {
    pinnedToBottomRef.current = true;
    programmaticScrollRef.current = false;
    setShowScrollPill(false);
    const raf = window.requestAnimationFrame(() => {
      scrollToBottomInstant();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [sessionId, scrollToBottomSignal, scrollToBottomInstant]);

  // Open inline notes editor when triggered from Composer `让 AI 记住` button
  useEffect(() => {
    if (openNotesSignal <= 0) return;
    setAddingNote(true);
    const scroller = scrollerRef.current;
    if (scroller) {
      programmaticScrollRef.current = false;
      scroller.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [openNotesSignal]);

  // Auto-follow content growth (streaming chunks, expanding tables/code blocks, new entries)
  // whenever `pinnedToBottomRef` is locked. Never fights manual scroll-up.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      if (pinnedToBottomRef.current) {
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
  }, []);

  // Secondary bottom sentinel observer to clear floating pill reliably across Chromium & WKWebView
  useEffect(() => {
    const scroller = scrollerRef.current;
    const sentinel = bottomSentinelRef.current;
    if (!scroller || !sentinel || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (ioEntries) => {
        const first = ioEntries[0];
        if (!first) return;
        if (first.isIntersecting) {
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
    });
    if (action === 'pin') {
      programmaticScrollRef.current = false;
      pinnedToBottomRef.current = true;
      setShowScrollPill(false);
    } else if (action === 'unpin') {
      pinnedToBottomRef.current = false;
      setShowScrollPill(true);
    }
  }, []);

  const handleUserScrollInterrupt = useCallback(() => {
    programmaticScrollRef.current = false;
  }, []);

  const handleJumpToLatest = useCallback(() => {
    const scroller = scrollerRef.current;
    pinnedToBottomRef.current = true;
    programmaticScrollRef.current = true;
    setShowScrollPill(false);
    if (!scroller) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({
      top: scroller.scrollHeight,
      behavior: prefersReduced ? 'auto' : 'smooth',
    });
  }, []);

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

  const showNotesBar = notes.length > 0 || addingNote;

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={scrollerRef}
        data-testid="turn-stream-scroller"
        className="sv-scroll sv-turn-scroller flex-1 min-h-0 px-6 pt-5 pb-10"
        onScroll={handleScroll}
        onWheel={handleUserScrollInterrupt}
        onTouchStart={handleUserScrollInterrupt}
        onPointerDown={handleUserScrollInterrupt}
      >
        <div ref={contentRef} className="max-w-[780px] mx-auto space-y-6">
          {/* Pinned session notes bar — shown quietly only when notes exist or adding */}
          {showNotesBar && (
            <section
              aria-label="让 AI 记住（仅当前会话生效）"
              data-testid="pinned-notes-bar"
              className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-[3px] border text-xs"
              style={{
                backgroundColor: 'var(--sv-surface)',
                borderColor: 'var(--sv-border)',
                color: 'var(--sv-ink-muted)',
              }}
            >
              <button
                type="button"
                data-testid="pinned-notes-title-btn"
                popoverTarget="sv-remember-bar-tip"
                popoverTargetAction="show"
                aria-expanded={barRememberTip.isOpen}
                className="sv-remember-bar-trigger inline-flex items-center gap-1.5 bg-transparent border-0 p-0 text-xs cursor-pointer hover:underline underline-offset-2"
                style={{ fontWeight: 600, color: 'var(--sv-ink)' }}
                {...barRememberTip.triggerProps}
              >
                <Pin size={13} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)', flexShrink: 0 }} />
                <span>让 AI 记住：</span>
              </button>
              <RememberPrinciplePopover
                id="sv-remember-bar-tip"
                testId="remember-bar-popover"
                popoverRef={barRememberTip.popoverRef}
                {...barRememberTip.popoverProps}
              />
              {notes.map((item, idx) =>
                editingNoteIdx === idx ? (
                  <span key={`edit-${idx}`} className="inline-flex items-center gap-1">
                    <label htmlFor={`sv-edit-note-${idx}`} className="sv-sr-only">
                      编辑「让 AI 记住」条目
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
                      className="px-2 py-0.5 rounded-[4px] text-xs"
                      style={{
                        backgroundColor: 'var(--sv-card)',
                        border: '1px solid var(--sv-amber-border)',
                        color: 'var(--sv-ink)',
                      }}
                      autoFocus
                    />
                  </span>
                ) : (
                  <span
                    key={`${item}-${idx}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px]"
                    style={{
                      backgroundColor: 'var(--sv-card)',
                      border: '1px solid var(--sv-border)',
                      color: 'var(--sv-ink)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNoteIdx(idx);
                        setEditingNoteText(item);
                      }}
                      title="点击编辑此条要求"
                      className="bg-transparent border-0 p-0 text-inherit cursor-pointer"
                    >
                      {item}
                    </button>
                    <button
                      type="button"
                      aria-label={`移除要求 ${item}`}
                      onClick={() => handleRemoveNote(idx)}
                      className="inline-flex items-center justify-center bg-transparent border-0 p-0 cursor-pointer"
                      style={{ color: 'var(--sv-ink-subtle)' }}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                ),
              )}
              {addingNote ? (
                <span className="inline-flex items-center gap-1.5">
                  <label htmlFor="sv-new-note" className="sv-sr-only">
                    新增「让 AI 记住」条目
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
                    placeholder="例如：输出保留原有类型签名（仅当前会话生效）"
                    className="px-2 py-0.5 rounded-[4px] text-xs"
                    style={{
                      backgroundColor: 'var(--sv-card)',
                      border: '1px solid var(--sv-border-strong)',
                      color: 'var(--sv-ink)',
                    }}
                    autoFocus
                  />
                  <button type="button" className="sv-btn text-xs" onClick={handleAddNote}>
                    添加
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  data-testid="add-note-btn"
                  className="sv-btn sv-btn-ghost text-xs"
                  onClick={() => setAddingNote(true)}
                >
                  <Plus size={12} aria-hidden="true" />
                  加一条
                </button>
              )}
            </section>
          )}

          {/* Honest Undo Report Card */}
          {lastUndoReport && (
            <section
              data-testid="undo-report-banner"
              aria-label="撤回结果明细"
              className="sv-card px-3.5 py-2.5 text-xs space-y-1.5"
              style={{ borderColor: 'var(--sv-border-strong)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span style={{ fontWeight: 600, color: 'var(--sv-ink)' }}>
                  已撤回（仅还原 .undo 备份）
                </span>
                <button
                  type="button"
                  className="sv-btn sv-btn-ghost"
                  aria-label="关闭撤回报告"
                  onClick={onDismissUndoReport}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="px-2.5 py-1.5 rounded-[4px]" style={{ backgroundColor: 'var(--sv-ok-wash)' }}>
                  <div style={{ color: 'var(--sv-ok)', fontWeight: 600 }}>
                    ✓ 已一键撤回（{lastUndoReport.restoredFiles.length} 个文件）
                  </div>
                  <div className="sv-mono mt-0.5" style={{ color: 'var(--sv-ink)' }}>
                    {lastUndoReport.restoredFiles.join(', ') || '无'}
                  </div>
                </div>
                <div className="px-2.5 py-1.5 rounded-[4px]" style={{ backgroundColor: 'var(--sv-surface)' }}>
                  <div style={{ color: 'var(--sv-ink-muted)', fontWeight: 600 }}>
                    外部改动保持原样（{lastUndoReport.skippedExternal.length} 项）
                  </div>
                  <div className="sv-mono mt-0.5" style={{ color: 'var(--sv-ink-subtle)' }}>
                    {lastUndoReport.skippedExternal.join(', ') || '无'}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Zero-bubble editorial turn stream with 28px monospace rail & ink marker */}
          <ol className="m-0 p-0 list-none space-y-6">
            {visibleEntries.map((entry) => {
              const resolvedTurn = turnNumbers.get(entry.id) ?? entry.turn_index;
              const turnNum = resolvedTurn ? String(resolvedTurn).padStart(2, '0') : '··';
              const isSelected = resolvedTurn !== undefined && resolvedTurn === selectedTurnIndex;
              const undoTargetTurnId = findEnclosingUserTurnId(entries, entry.id);

              if (entry.type === 'user') {
                return (
                  <li
                    key={entry.id}
                    data-entry-id={entry.id}
                    className="sv-turn-row group"
                    onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                  >
                    <button
                      type="button"
                      className="sv-mono sv-tabular text-xs text-right bg-transparent border-0 p-0 pt-0.5 cursor-pointer"
                      style={{
                        color: isSelected ? 'var(--sv-amber-ink)' : 'var(--sv-ink-subtle)',
                        fontWeight: isSelected ? 600 : 400,
                      }}
                      aria-label={`选择第 ${turnNum} 轮查看上下文`}
                    >
                      {turnNum}
                    </button>
                    <div
                      className="pl-3.5 py-0.5 space-y-1.5"
                      style={{
                        borderInlineStart: `2px solid ${isSelected ? 'var(--sv-amber)' : 'var(--sv-ink)'}`,
                      }}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <p
                          className="m-0 text-[0.9375rem] leading-[1.55] min-w-0 flex-1"
                          style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
                        >
                          {entry.text}
                        </p>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {entry.branch_label && (
                            <span
                              className="text-[11px] px-1.5 py-0.5 rounded-[4px]"
                              style={{
                                backgroundColor: 'var(--sv-amber-wash)',
                                color: 'var(--sv-amber-ink)',
                                border: '1px solid var(--sv-amber-border)',
                              }}
                            >
                              ⑂ {entry.branch_label}
                            </span>
                          )}
                          <button
                            type="button"
                            className="sv-btn sv-btn-ghost text-xs opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                            onClick={(e) => {
                              e.stopPropagation();
                              onForkFromEntry(entry.id);
                            }}
                            title="从此处分叉试新思路（对话分叉，磁盘文件保持原样）"
                          >
                            <GitBranch size={12} aria-hidden="true" />
                            分叉
                          </button>
                        </div>
                      </div>
                    </div>
                  </li>
                );
              }

              if (entry.type === 'steer' || entry.type === 'follow_up') {
                return (
                  <li key={entry.id} className="sv-turn-row">
                    <span
                      className="sv-mono text-xs pt-0.5 text-right"
                      style={{ color: 'var(--sv-amber-ink)' }}
                      aria-hidden="true"
                    >
                      {entry.type === 'steer' ? '↪' : '↳'}
                    </span>
                    <div
                      className="px-3 py-2 rounded-[4px] flex flex-wrap items-center justify-between gap-2 text-xs"
                      style={{
                        backgroundColor: 'var(--sv-amber-wash)',
                        border: '1px solid var(--sv-amber-border)',
                      }}
                    >
                      <span style={{ color: 'var(--sv-ink)' }}>
                        <strong style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}>
                          {entry.type === 'steer' ? '插话纠偏：' : '排队续做：'}
                        </strong>
                        {entry.text}
                      </span>
                      <button
                        type="button"
                        className="sv-btn text-xs"
                        onClick={() => onSaveSteerAsRule(entry.text ?? '')}
                      >
                        存为规则
                      </button>
                    </div>
                  </li>
                );
              }

              if (entry.type === 'tool_result') {
                const failed = entry.ok === false || entry.interrupted || entry.uncertain;
                return (
                  <li
                    key={entry.id}
                    data-entry-id={entry.id}
                    data-testid="tool-result-row"
                    className="sv-turn-row"
                    onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                  >
                    <span
                      className="sv-mono text-xs pt-1 text-right"
                      style={{ color: failed ? 'var(--sv-amber-ink)' : 'var(--sv-ok)' }}
                      aria-hidden="true"
                    >
                      {failed ? '!' : '✓'}
                    </span>
                    <div className="min-w-0 space-y-2">
                      <div
                        className="px-3 py-2 rounded-[4px] border text-xs space-y-1"
                        style={{
                          backgroundColor: 'var(--sv-surface)',
                          borderColor: failed ? 'var(--sv-amber-border)' : 'var(--sv-border)',
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            {failed ? (
                              <AlertTriangle size={12} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
                            ) : (
                              <Wrench size={12} aria-hidden="true" style={{ color: 'var(--sv-ink-muted)' }} />
                            )}
                            <span className="sv-mono" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                              {entry.tool_name ?? '工具调用'}
                            </span>
                            {entry.interrupted && (
                              <span
                                className="px-1.5 py-0.5 rounded-[4px] text-[11px]"
                                style={{ backgroundColor: 'var(--sv-amber-wash)', color: 'var(--sv-amber-ink)' }}
                              >
                                已中断
                              </span>
                            )}
                            {entry.uncertain && (
                              <span
                                className="px-1.5 py-0.5 rounded-[4px] text-[11px]"
                                style={{ backgroundColor: 'var(--sv-amber-wash)', color: 'var(--sv-amber-ink)' }}
                              >
                                结果不确定
                              </span>
                            )}
                            {entry.summary && (
                              <span className="truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                                {entry.summary}
                              </span>
                            )}
                          </span>
                          <span className="inline-flex items-center gap-2 shrink-0">
                            {entry.duration_ms !== undefined && (
                              <span className="sv-mono sv-tabular text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                                {entry.duration_ms}ms
                              </span>
                            )}
                            {entry.blob && (
                              <button
                                type="button"
                                className="sv-btn sv-btn-ghost text-[11px]"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const target = resolveBlobPath(sessionJsonlPath, entry.blob!);
                                  void client.host
                                    .revealPath(target)
                                    .then(() => onNotify(`已定位溢出输出文件：${target}`))
                                    .catch((err: unknown) =>
                                      onError
                                        ? onError(err, '无法定位溢出输出文件')
                                        : onNotify('无法定位溢出输出文件'),
                                    );
                                }}
                              >
                                <FileText size={11} aria-hidden="true" />
                                完整输出
                              </button>
                            )}
                          </span>
                        </div>
                        {entry.output && entry.output !== entry.summary && (
                          <pre
                            className="m-0 pt-1 text-[11px] overflow-x-auto max-h-36 whitespace-pre-wrap"
                            style={{ color: 'var(--sv-ink-muted)' }}
                          >
                            {entry.output}
                          </pre>
                        )}
                      </div>

                      {entry.changes && entry.changes.length > 0 && (
                        <ChangeCards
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
                  <li key={entry.id} data-entry-id={entry.id} className="sv-turn-row">
                    <span className="sv-mono text-xs pt-0.5 text-right" style={{ color: 'var(--sv-ink-subtle)' }} aria-hidden="true">
                      ·
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.hook_applied.map((hook) => (
                        <span
                          key={`${entry.id}-${hook.ruleId}`}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[2px] text-xs"
                          style={{
                            backgroundColor: 'var(--sv-hover)',
                            border: '1px solid var(--sv-border)',
                            color: 'var(--sv-ink-muted)',
                          }}
                        >
                          <span
                            className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                            style={{
                              backgroundColor: hook.kind === 'run' ? 'var(--sv-amber)' : 'var(--sv-ink-subtle)',
                            }}
                            aria-hidden="true"
                          />
                          <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                            {hook.kind === 'run' ? '规则' : '提醒'}
                          </span>
                          <span className="sv-mono sv-tabular text-[11px]" style={{ color: 'var(--sv-ink-muted)' }}>
                            · {hook.summary}
                            {hook.kind === 'run' && hook.exitCode !== undefined
                              ? ` · exit ${hook.exitCode}${hook.durationMs ? ` · ${(hook.durationMs / 1000).toFixed(1)}s` : ''}`
                              : ''}
                          </span>
                        </span>
                      ))}
                    </div>
                  </li>
                );
              }

              // Assistant entry
              const isStreamingThis = streamingEntryId === entry.id;
              const thoughtOpen = expandedThoughts[entry.id] ?? (isStreamingThis && !entry.text);

              return (
                <li
                  key={entry.id}
                  data-entry-id={entry.id}
                  className="sv-turn-row"
                  onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                >
                  <div className="pt-1.5 flex justify-end">
                    <span
                      className="inline-block w-1.5 h-1.5 rounded-full"
                      style={{
                        backgroundColor: isStreamingThis ? 'var(--sv-amber)' : 'var(--sv-border-strong)',
                      }}
                      aria-hidden="true"
                    />
                  </div>

                  <div className="min-w-0 space-y-2">
                    {/* Collapsible ThoughtBlock summary */}
                    {entry.thought?.summary && (
                      <div>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-xs bg-transparent border-0 p-0 cursor-pointer"
                          style={{ color: 'var(--sv-ink-subtle)' }}
                          aria-expanded={thoughtOpen}
                          onClick={() =>
                            setExpandedThoughts((prev) => ({
                              ...prev,
                              [entry.id]: !prev[entry.id],
                            }))
                          }
                        >
                          {thoughtOpen ? (
                            <ChevronDown size={13} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={13} aria-hidden="true" />
                          )}
                          <span>思考摘要</span>
                          {entry.thought.opaque && (
                            <span className="sv-mono text-[11px]">
                              · {entry.thought.opaque.wire}
                            </span>
                          )}
                        </button>
                        {thoughtOpen && (
                          <div
                            className="mt-1.5 pl-3 py-1 text-xs leading-[1.55]"
                            style={{
                              borderInlineStart: '2px solid var(--sv-border)',
                              color: 'var(--sv-ink-muted)',
                            }}
                          >
                            {entry.thought.summary}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Rule applied badges: restrained Avant-Garde Swiss hairline chip */}
                    {entry.hook_applied && entry.hook_applied.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        {entry.hook_applied.map((hook) => (
                          <span
                            key={`${entry.id}-${hook.ruleId}`}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[2px] text-xs"
                            style={{
                              backgroundColor: 'var(--sv-hover)',
                              border: '1px solid var(--sv-border)',
                              color: 'var(--sv-ink-muted)',
                            }}
                          >
                            <span
                              className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                              style={{
                                backgroundColor: hook.kind === 'run' ? 'var(--sv-amber)' : 'var(--sv-ink-subtle)',
                              }}
                              aria-hidden="true"
                            />
                            <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                              {hook.kind === 'run' ? '规则' : '提醒'}
                            </span>
                            <span className="sv-mono sv-tabular text-[11px]" style={{ color: 'var(--sv-ink-muted)' }}>
                              · {hook.summary}
                              {hook.kind === 'run' && hook.exitCode !== undefined
                                ? ` · exit ${hook.exitCode}${hook.durationMs ? ` · ${(hook.durationMs / 1000).toFixed(1)}s` : ''}`
                                : ''}
                            </span>
                          </span>
                        ))}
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

                    {/* Proposed tool calls summary pills */}
                    {entry.tool_calls && entry.tool_calls.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {entry.tool_calls.map((tc) => (
                          <span
                            key={tc.id}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] sv-mono text-[11px]"
                            style={{
                              backgroundColor: 'var(--sv-surface)',
                              border: '1px solid var(--sv-border)',
                              color: 'var(--sv-ink-muted)',
                            }}
                          >
                            <Wrench size={11} aria-hidden="true" />
                            <span>{tc.name}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Honest file change cards */}
                    {entry.changes && entry.changes.length > 0 && (
                      <ChangeCards
                        changes={entry.changes}
                        entryId={undoTargetTurnId}
                        onOpenDiff={onOpenDiff}
                        onUndoTurn={onUndoTurn}
                        onNotify={onNotify}
                      />
                    )}

                    {/* Direction-B External Peer Sub-track */}
                    {entry.peer_track && (
                      <PeerSubTrackCard track={entry.peer_track} onAction={onPeerAction} />
                    )}

                    {isStreamingThis && (
                      <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--sv-amber-ink)' }}>
                        <span
                          className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: 'var(--sv-amber)' }}
                          aria-hidden="true"
                        />
                        <span>生成中…</span>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>

          {/* Bottom sentinel for IntersectionObserver auto-follow */}
          <div ref={bottomSentinelRef} className="h-px w-full shrink-0" aria-hidden="true" />
        </div>
      </div>

      {/* Floating Scroll-to-Bottom Pill — appears ONLY when user scrolls up away from bottom */}
      {showScrollPill && (
        <div className="sv-scroll-pill-wrap">
          <button
            type="button"
            data-testid="scroll-to-bottom-btn"
            className="sv-scroll-pill"
            onClick={handleJumpToLatest}
          >
            {isRunning && (
              <span
                className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--sv-amber)' }}
                aria-hidden="true"
              />
            )}
            <span>{isRunning ? '正在生成 · ' : ''}</span>
            <ArrowDown size={12} aria-hidden="true" />
            <span>回到最新</span>
          </button>
        </div>
      )}
    </div>
  );
}
