import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, FileText, GitBranch, Pin, Plus, X } from 'lucide-react';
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

function describeToolArgs(args: Record<string, unknown>): string {
  for (const key of ['command', 'path', 'pattern', 'query']) {
    const v = args[key];
    if (typeof v === 'string' && v) return v;
  }
  const keys = Object.keys(args);
  return keys.length > 0 ? JSON.stringify(args) : '';
}

function HookRows({ entryId, hooks }: { entryId: string; hooks: HookApplied[] }) {
  return (
    <>
      {hooks.map((hook) => (
        <div key={`${entryId}-${hook.ruleId}`} className="sv-step" data-testid="hook-applied-row">
          <span className="sv-step-kind">{hook.kind === 'run' ? '规则' : '提醒'}</span>
          <span className="sv-step-body" style={{ color: 'var(--sv-ink-muted)' }}>
            {hook.ruleName}
            {hook.summary && hook.summary !== hook.ruleName && (
              <span className="sv-mono" style={{ color: 'var(--sv-ink-subtle)' }}>
                {'　'}
                {hook.summary}
              </span>
            )}
          </span>
          <span className="sv-step-side sv-num">
            {hook.kind === 'run' && hook.exitCode !== undefined
              ? `exit ${hook.exitCode}${hook.durationMs ? ` · ${(hook.durationMs / 1000).toFixed(1)}s` : ''}`
              : hook.slot}
          </span>
        </div>
      ))}
    </>
  );
}

/** External collaborator sub-track: dashed rules mark work StarVessel does not control. */
function PeerSubTrackCard({
  track,
  onAction,
}: {
  track: PeerTrackUpdate;
  onAction: (track: PeerTrackUpdate, action: 'confirm' | 'stop') => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const live = track.status === 'running' || track.status === 'needs_confirm';
  const statusText =
    track.status === 'running'
      ? `进行中 ${formatElapsed(track.elapsedSecs)}`
      : track.status === 'needs_confirm'
        ? `等待确认 ${formatElapsed(track.elapsedSecs)}`
        : track.status === 'done'
          ? '已完成'
          : '已停止';

  return (
    <section
      aria-label={`${track.peerName} 外部协同子轨`}
      className="sv-steps mt-3"
      data-external="true"
      data-testid="peer-subtrack-card"
    >
      <div className="sv-step">
        <span className="sv-step-kind" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
          {track.peerName}
        </span>
        <span className="sv-step-body" style={{ color: 'var(--sv-ink-muted)' }}>
          外部协作者{'　'}
          {track.handoffSummary}
        </span>
        <span className="sv-step-side">
          <span className="sv-num">{statusText}</span>
          <button type="button" className="sv-link" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? '收起' : '展开'}
          </button>
        </span>
      </div>
      <div className="sv-step">
        <span className="sv-step-kind">进度</span>
        <span className="sv-step-body sv-tabular" style={{ color: 'var(--sv-ink-muted)' }}>
          {track.progressText}
        </span>
        <span className="sv-step-side">
          {live && (
            <button type="button" className="sv-link" onClick={() => onAction(track, 'stop')}>
              停止
            </button>
          )}
        </span>
      </div>
      {track.pendingConfirmLabel && (
        <div className="sv-step">
          <span className="sv-step-kind">请求</span>
          <span className="sv-step-body">{track.pendingConfirmLabel}</span>
          <span className="sv-step-side">
            <button type="button" className="sv-link" data-strong="true" onClick={() => onAction(track, 'confirm')}>
              去处理 ↵
            </button>
          </span>
        </div>
      )}
      {expanded && (
        <div className="sv-step">
          <span className="sv-step-kind">记录</span>
          <div className="sv-step-detail" style={{ gridColumn: '2 / -1', paddingBlock: 4 }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>用量：{formatPeerUsage(track.usage)}</span>
              <span className="sv-mono">{track.handoffDir}</span>
            </div>
            <ul className="m-0 mt-1 p-0 list-none sv-mono text-[11.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
              {track.logs.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </div>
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
  const fromExec = externalChanges.some((c) => c.source === 'external_exec');
  const fromPeer = externalChanges.some((c) => c.source === 'external_peer');
  const externalOrigin = fromExec && fromPeer ? 'exec 与外部协作者' : fromPeer ? '外部协作者' : 'exec';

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
            {change.reverted && <span style={{ color: 'var(--sv-ink-subtle)' }}>{'　'}已撤回</span>}
          </span>
          <span className="sv-step-side">
            {change.diffPreview && (
              <button type="button" className="sv-link" onClick={() => onOpenDiff(change)}>
                Diff
              </button>
            )}
            <button type="button" className="sv-link" disabled={change.reverted} onClick={() => onUndoTurn(entryId)}>
              {change.reverted ? '已撤回' : '撤回'}
            </button>
          </span>
        </div>
      ))}

      {/* Honest external change disclosure — never pretends exec/peer edits are one-click undoable */}
      {externalChanges.length > 0 && (
        <div className="sv-step" data-testid="external-changes-row">
          <span className="sv-step-kind">外部</span>
          <span className="sv-step-body" style={{ color: 'var(--sv-ink-muted)' }}>
            <span className="sv-mono">{externalChanges.map((c) => c.path).join(', ')}</span>
            {'　'}由 {externalOrigin} 产生，不可撤回
          </span>
          <span className="sv-step-side">
            <button
              type="button"
              className="sv-link"
              aria-expanded={showExternalList}
              onClick={() => setShowExternalList((v) => !v)}
            >
              {showExternalList ? '收起' : '列表'}
            </button>
            <button
              type="button"
              className="sv-link sv-mono"
              onClick={() => onNotify('请在终端执行 git diff 审阅外部命令改动')}
            >
              git diff
            </button>
          </span>
          {showExternalList && (
            <ul className="sv-step-detail m-0 p-0 list-none sv-mono text-[11.5px]">
              {externalChanges.map((c) => (
                <li key={c.path}>
                  {c.path}（{c.source === 'external_peer' ? '外部协作者' : 'exec'}）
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
        className="sv-scroll sv-turn-scroller flex-1 min-h-0 px-8 pt-5 pb-10"
        onScroll={handleScroll}
        onWheel={handleUserScrollInterrupt}
        onTouchStart={handleUserScrollInterrupt}
        onPointerDown={handleUserScrollInterrupt}
      >
        <div ref={contentRef} className="max-w-[800px] mx-auto flex flex-col">
          {/* Session notes line — shown quietly only when notes exist or one is being added */}
          {showNotesBar && (
            <section
              aria-label="让 AI 记住（仅当前会话生效）"
              data-testid="pinned-notes-bar"
              className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pb-3 mb-4 border-b text-[13px]"
              style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink)' }}
            >
              <button
                type="button"
                data-testid="pinned-notes-title-btn"
                popoverTarget="sv-remember-bar-tip"
                popoverTargetAction="show"
                aria-expanded={barRememberTip.isOpen}
                className="sv-remember-bar-trigger sv-link inline-flex items-center gap-1.5"
                {...barRememberTip.triggerProps}
              >
                <Pin size={12} aria-hidden="true" style={{ flexShrink: 0 }} />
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
                  <span key={`edit-${idx}`} className="inline-flex items-center">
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
                      title="点击编辑此条要求"
                      className="bg-transparent border-0 p-0 text-inherit cursor-pointer"
                      style={{ fontWeight: 600 }}
                    >
                      {item}
                    </button>
                    <button
                      type="button"
                      aria-label={`移除要求 ${item}`}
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
                    className="sv-input-line"
                    style={{ blockSize: 24 }}
                    autoFocus
                  />
                  <button type="button" className="sv-link" data-strong="true" onClick={handleAddNote}>
                    添加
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
                  加一条
                </button>
              )}
            </section>
          )}

          {/* Honest undo report */}
          {lastUndoReport && (
            <section
              data-testid="undo-report-banner"
              aria-label="撤回结果明细"
              className="sv-card mb-4 pl-4 pr-2 py-2.5 text-[13px] grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 items-start"
            >
              <div className="flex flex-col gap-1 min-w-0">
                <span style={{ fontWeight: 600 }}>已撤回（仅还原 .undo 备份）</span>
                <span style={{ color: 'var(--sv-ink-muted)' }}>
                  已一键撤回（{lastUndoReport.restoredFiles.length} 个文件）{'　'}
                  <span className="sv-mono text-xs" style={{ color: 'var(--sv-ink)' }}>
                    {lastUndoReport.restoredFiles.join(', ') || '无'}
                  </span>
                </span>
                <span style={{ color: 'var(--sv-ink-muted)' }}>
                  外部改动保持原样（{lastUndoReport.skippedExternal.length} 项）{'　'}
                  <span className="sv-mono text-xs">{lastUndoReport.skippedExternal.join(', ') || '无'}</span>
                </span>
              </div>
              <button
                type="button"
                className="sv-btn sv-btn-ghost sv-btn-icon"
                aria-label="关闭撤回报告"
                onClick={onDismissUndoReport}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </section>
          )}

          {/* Editorial turn stream: 48px mono turn rail, questions in 600, harness actions as hairline step rows */}
          <ol className="m-0 p-0 list-none flex flex-col">
            {visibleEntries.map((entry, entryIdx) => {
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
                    style={{ marginBlockStart: entryIdx === 0 ? 0 : 30 }}
                    onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                  >
                    <button
                      type="button"
                      className="sv-turn-no"
                      data-selected={isSelected ? 'true' : 'false'}
                      aria-label={`选择第 ${turnNum} 轮查看上下文`}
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
                          title="从此处分叉试新思路（对话分叉，磁盘文件保持原样）"
                        >
                          <GitBranch size={12} aria-hidden="true" />
                          分叉
                        </button>
                      </div>
                    </div>
                  </li>
                );
              }

              if (entry.type === 'steer' || entry.type === 'follow_up') {
                return (
                  <li key={entry.id} className="sv-turn-row mt-3">
                    <span aria-hidden="true" />
                    <div className="sv-steps">
                      <div className="sv-step">
                        <span className="sv-step-kind" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                          {entry.type === 'steer' ? '插话' : '排队'}
                        </span>
                        <span className="sv-step-body">{entry.text}</span>
                        <span className="sv-step-side">
                          <button type="button" className="sv-link" onClick={() => onSaveSteerAsRule(entry.text ?? '')}>
                            存为规则
                          </button>
                        </span>
                      </div>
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
                    className="sv-turn-row mt-3"
                    onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                  >
                    <span aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="sv-steps">
                        <div className="sv-step">
                          <span className="sv-step-kind sv-mono">{entry.tool_name ?? '工具'}</span>
                          <span className="sv-step-body" style={{ color: 'var(--sv-ink-muted)' }}>
                            {failed && (
                              <span style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                                {entry.interrupted ? '已中断' : entry.uncertain ? '结果不确定' : '未成功'}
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
                          {entry.output && entry.output !== entry.summary && (
                            <pre className="sv-step-detail m-0 text-[11.5px] overflow-x-auto max-h-36">{entry.output}</pre>
                          )}
                        </div>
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
                  <li key={entry.id} data-entry-id={entry.id} className="sv-turn-row mt-3">
                    <span aria-hidden="true" />
                    <div className="sv-steps">
                      <HookRows entryId={entry.id} hooks={entry.hook_applied} />
                    </div>
                  </li>
                );
              }

              // Assistant entry
              const isStreamingThis = streamingEntryId === entry.id;
              const thoughtOpen = expandedThoughts[entry.id] ?? (isStreamingThis && !entry.text);
              const hasLeadSteps = Boolean(entry.thought?.summary) || Boolean(entry.hook_applied?.length);

              return (
                <li
                  key={entry.id}
                  data-entry-id={entry.id}
                  className="sv-turn-row mt-3"
                  onClick={() => resolvedTurn && onSelectTurn(resolvedTurn)}
                >
                  <span aria-hidden="true" />

                  <div className="min-w-0">
                    {/* What the harness did before the answer: thinking summary + applied rules */}
                    {hasLeadSteps && (
                      <div className="sv-steps mb-3">
                        {entry.thought?.summary && (
                          <div className="sv-step">
                            <span className="sv-step-kind">思考</span>
                            <span className="sv-step-body" style={{ color: 'var(--sv-ink-muted)' }}>
                              摘要 {entry.thought.summary.length} 字
                              {entry.thought.opaque && (
                                <span className="sv-mono" style={{ color: 'var(--sv-ink-subtle)' }}>
                                  {'　'}
                                  {entry.thought.opaque.wire}
                                </span>
                              )}
                            </span>
                            <span className="sv-step-side">
                              <button
                                type="button"
                                className="sv-link"
                                aria-expanded={thoughtOpen}
                                aria-label={thoughtOpen ? '收起思考摘要' : '展开思考摘要'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExpandedThoughts((prev) => ({ ...prev, [entry.id]: !thoughtOpen }));
                                }}
                              >
                                {thoughtOpen ? '收起' : '展开'}
                              </button>
                            </span>
                            {thoughtOpen && <div className="sv-step-detail">{entry.thought.summary}</div>}
                          </div>
                        )}
                        {entry.hook_applied && entry.hook_applied.length > 0 && (
                          <HookRows entryId={entry.id} hooks={entry.hook_applied} />
                        )}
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
                    {entry.tool_calls && entry.tool_calls.length > 0 && (
                      <div className="sv-steps mt-3">
                        {entry.tool_calls.map((tc) => (
                          <div key={tc.id} className="sv-step">
                            <span className="sv-step-kind sv-mono">{tc.name}</span>
                            <span className="sv-step-body sv-mono">{describeToolArgs(tc.args ?? {})}</span>
                            <span className="sv-step-side" />
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Honest file change rows */}
                    {entry.changes && entry.changes.length > 0 && (
                      <ChangeCards
                        changes={entry.changes}
                        entryId={undoTargetTurnId}
                        onOpenDiff={onOpenDiff}
                        onUndoTurn={onUndoTurn}
                        onNotify={onNotify}
                      />
                    )}

                    {/* External collaborator sub-track */}
                    {entry.peer_track && <PeerSubTrackCard track={entry.peer_track} onAction={onPeerAction} />}

                    {isStreamingThis && (
                      <div className="flex items-center gap-2 pt-3 text-[13px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                        <span
                          className="inline-block w-[7px] h-[15px] shrink-0"
                          style={{ backgroundColor: 'var(--sv-ink)' }}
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
            <span>{isRunning ? '正在生成 · ' : ''}</span>
            <ArrowDown size={12} aria-hidden="true" />
            <span>回到最新</span>
          </button>
        </div>
      )}
    </div>
  );
}
