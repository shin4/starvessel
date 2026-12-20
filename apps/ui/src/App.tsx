import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  isMacDesktopOverlay,
  type ConfirmDecision,
  type ConfirmRequest,
  type ContextSnapshot,
  type CoreClient,
  type FileChangeItem,
  type LoopBeat,
  type PeerTrackUpdate,
  type Rule,
  type ServerEvent,
  type SessionEntry,
  type SessionSummary,
  type TrustMode,
  type TrustScope,
  type UndoReport,
} from './core/client';
import { asFixtureClient, createAppCoreClient } from './core/create-client';
import { L as fixtureText } from './core/fixture-client';
import {
  applyStreamDelta,
  classifyClientError,
  getLatestNotes,
  isAbnormalDoneBeat,
  type DeskError,
} from './core/stream-reducer';
import { useFpsMeter } from './hooks/useFpsMeter';
import { useHintPopoverFallback } from './hooks/useHintPopoverFallback';
import { useImeTextarea } from './hooks/useImeTextarea';
import { useTheme } from './hooks/useTheme';
import { getT, useT, type Messages } from './i18n';
import { CommandPalette } from './components/CommandPalette';
import { Composer } from './components/Composer';
import { ContextGauge } from './components/ContextGauge';
import { DiffDialog } from './components/DiffDialog';
import { EmptyDeskState } from './components/EmptyDeskState';
import { LeftRail } from './components/LeftRail';
import { LuminousLens, type LensTab } from './components/LuminousLens';
import { M0SpikePanel } from './components/M0SpikePanel';
import { SettingsDialog } from './components/SettingsDialog';
import { StatusFilament } from './components/StatusFilament';
import { TopBar } from './components/TopBar';
import { TurnStream } from './components/TurnStream';

/**
 * Sentinels for "nothing assembled yet". They carry no display strings: `App` swaps in the
 * localized placeholder at render time so a language switch updates it immediately.
 */
const EMPTY_CONTEXT: ContextSnapshot = {
  totalTokens: 0,
  limitTokens: 128000,
  cachedTokens: 0,
  cacheHitRatio: 0,
  buckets: [],
  turnDeltas: [],
};

/** The empty context with its four placeholder buckets labelled in the active locale. */
function localizedEmptyContext(t: Messages['app']): ContextSnapshot {
  const e = t.emptyContext;
  return {
    ...EMPTY_CONTEXT,
    buckets: [
      { key: 'system', label: e.system.label, tokens: 0, preview: [e.system.preview] },
      { key: 'rules_and_notes', label: e.rulesAndNotes.label, tokens: 0, detailCount: 0, preview: [e.rulesAndNotes.preview] },
      { key: 'files_and_tools', label: e.filesAndTools.label, tokens: 0, preview: [e.filesAndTools.preview] },
      { key: 'conversation', label: e.conversation.label, tokens: 0, preview: [e.conversation.preview] },
    ],
  };
}

const IDLE_BEAT: LoopBeat = {
  turnIndex: 1,
  stepIndex: 1,
  stage: 'next',
  state: 'idle',
  headline: '',
};

export interface AppProps {
  clientOverride?: CoreClient;
}

export function App({ clientOverride }: AppProps) {
  const client = useMemo(() => clientOverride ?? createAppCoreClient(), [clientOverride]);
  const fixture = useMemo(() => asFixtureClient(client), [client]);
  const macOverlay = useMemo(() => isMacDesktopOverlay(), []);

  useHintPopoverFallback();

  const {
    preference: themePreference,
    resolved: resolvedTheme,
    setPreference: setTheme,
    toggleTheme,
  } = useTheme();

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [entries, setEntries] = useState<SessionEntry[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const t = useT().app;
  const [beatState, setBeat] = useState<LoopBeat>(IDLE_BEAT);
  const [contextState, setContext] = useState<ContextSnapshot>(EMPTY_CONTEXT);
  const beat = useMemo(
    () => (beatState === IDLE_BEAT ? { ...IDLE_BEAT, headline: t.ready } : beatState),
    [beatState, t],
  );
  const context = useMemo(
    () => (contextState === EMPTY_CONTEXT ? localizedEmptyContext(t) : contextState),
    [contextState, t],
  );
  const [pendingConfirm, setPendingConfirm] = useState<ConfirmRequest | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [deskError, setDeskError] = useState<DeskError | null>(null);
  const [streamingEntryId, setStreamingEntryId] = useState<string | null>(null);
  const [selectedTurnIndex, setSelectedTurnIndex] = useState<number>(1);
  const [trustScope, setTrustScope] = useState<TrustScope>('workspace');
  const [lastUndoReport, setLastUndoReport] = useState<UndoReport | null>(null);

  const [railCollapsed, setRailCollapsed] = useState(false);
  const [lensOpen, setLensOpen] = useState(false);
  const [lensExpanded, setLensExpanded] = useState(false);
  const [lensTab, setLensTab] = useState<LensTab>('context');
  const [spikeOpen, setSpikeOpen] = useState(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('spike') === '1',
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [diffChange, setDiffChange] = useState<FileChangeItem | null>(null);
  const [draft, setDraft] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [scrollToBottomSignal, setScrollToBottomSignal] = useState(0);
  const [openNotesSignal, setOpenNotesSignal] = useState(0);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEscRef = useRef<number>(0);

  const notify = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(null), 3800);
  }, []);

  const refreshSessionsAndRules = useCallback(async () => {
    try {
      const [sessList, ruleList] = await Promise.all([client.listSessions(), client.listRules()]);
      setSessions(sessList);
      setRules(ruleList);
      setActiveSessionId((prev) => {
        if (prev && sessList.some((s) => s.id === prev)) return prev;
        return sessList[0]?.id ?? '';
      });
    } catch (err: unknown) {
      setDeskError(classifyClientError(err, getT().app.errors.listSessions));
    } finally {
      setSessionsLoading(false);
    }
  }, [client]);

  const activeSession = useMemo(
    () =>
      sessions.find((s) => s.id === activeSessionId) ??
      sessions[0] ?? {
        id: '',
        title: t.fallbackTitle,
        workspace: null,
        model: 'deepseek-reasoner',
        trustMode: 'ask' as TrustMode,
        updatedAt: 0,
        jsonlPath: '~/.starvessel/sessions/',
      },
    [sessions, activeSessionId, t],
  );

  const hasSessions = sessions.length > 0 && Boolean(activeSession.id);

  const isRunning =
    streamingEntryId !== null ||
    beat.state === 'assembling' ||
    beat.state === 'compacting' ||
    beat.state === 'reasoning' ||
    beat.state === 'acting';

  const filamentState: 'idle' | 'active' | 'paused' = isRunning
    ? 'active'
    : pendingConfirm
      ? 'paused'
      : 'idle';

  const fpsStats = useFpsMeter(spikeOpen || isRunning);

  // Initial load of sessions and rules
  useEffect(() => {
    void refreshSessionsAndRules();
  }, [refreshSessionsAndRules]);

  // Open session entries & subscribe to live ServerEvent stream
  useEffect(() => {
    if (!activeSessionId) {
      setEntries([]);
      setPendingConfirm(null);
      setConfirmError(null);
      setStreamingEntryId(null);
      setContext(EMPTY_CONTEXT);
      setBeat(IDLE_BEAT);
      return;
    }

    let alive = true;
    let unsubscribe: (() => void) | null = null;

    const handleEvent = (ev: ServerEvent) => {
      if (!alive) return;
      switch (ev.kind) {
        case 'loop_beat':
          setBeat(ev.beat);
          if (ev.beat.turnIndex > 0) {
            setSelectedTurnIndex(ev.beat.turnIndex);
          }
          if (
            ev.beat.state === 'done' ||
            ev.beat.state === 'paused' ||
            ev.beat.state === 'idle'
          ) {
            setStreamingEntryId(null);
          }
          if (ev.beat.state === 'done') {
            if (isAbnormalDoneBeat(ev.beat)) {
              setDeskError(classifyClientError(ev.beat.rationale, getT().app.errors.runAbnormal));
            }
            void client
              .listSessions()
              .then((list) => {
                if (alive) setSessions(list);
              })
              .catch(() => {});
          }
          break;
        case 'context_snapshot':
          setContext(ev.snapshot);
          break;
        case 'confirm_needed':
          setConfirmError(null);
          setPendingConfirm(ev.req);
          break;
        case 'peer_track':
          setEntries((prev) => {
            const exists = prev.some((e) => e.peer_track?.trackId === ev.update.trackId);
            if (exists) {
              return prev.map((e) =>
                e.peer_track?.trackId === ev.update.trackId ? { ...e, peer_track: ev.update } : e,
              );
            }
            return [
              ...prev,
              {
                id: `e_peer_${ev.update.trackId}`,
                parent: prev[prev.length - 1]?.id ?? null,
                ts: Math.floor(Date.now() / 1000),
                type: 'assistant',
                turn_index: Math.max(1, ...prev.map((e) => e.turn_index ?? 0)),
                text: getT().app.peerDispatched(ev.update.peerName),
                peer_track: ev.update,
              },
            ];
          });
          break;
        case 'delta': {
          const d = ev.delta;
          setEntries((prev) => {
            const reduced = applyStreamDelta(prev, d);
            if (reduced.turnIndex !== undefined) {
              setSelectedTurnIndex(reduced.turnIndex);
            }
            if (reduced.activeStreamId !== undefined) {
              setStreamingEntryId(reduced.activeStreamId);
            }
            return reduced.entries;
          });
          if (d.kind === 'stream_done') {
            setStreamingEntryId((cur) => (cur === d.entryId ? null : cur));
          }
          break;
        }
        case 'hook_applied':
          notify(
            ev.hook.kind === 'run'
              ? getT().app.hookRan(ev.hook.ruleName)
              : getT().app.hookReminded(ev.hook.ruleName),
          );
          break;
      }
    };

    void client
      .openSession(activeSessionId)
      .then(async (list) => {
        if (!alive) return;
        setEntries(list);
        setStreamingEntryId(null);
        setLastUndoReport(null);
        setConfirmError(null);
        setDeskError(null);
        if (fixture) {
          const initialBeat = fixture.fixture.getInitialBeat(activeSessionId);
          setContext(fixture.fixture.getInitialContext(activeSessionId));
          setBeat(initialBeat);
          setSelectedTurnIndex(initialBeat.turnIndex || 1);
          setPendingConfirm(fixture.fixture.getInitialPendingConfirm(activeSessionId));
        } else {
          setContext(EMPTY_CONTEXT);
          setBeat(IDLE_BEAT);
          setSelectedTurnIndex(1);
          setPendingConfirm(null);
        }
        const lastEntryId = list.length > 0 ? list[list.length - 1].id : null;
        const unsub = await client.subscribe(activeSessionId, lastEntryId, handleEvent);
        if (!alive) {
          unsub();
          return;
        }
        unsubscribe = unsub;
      })
      .catch((err: unknown) => {
        if (alive) {
          setDeskError(classifyClientError(err, getT().app.errors.openSession));
        }
      });

    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [activeSessionId, client, fixture, notify]);

  const handleSendOrSteer = useCallback(() => {
    const trimmed = draft.trim();
    if (!trimmed || !activeSessionId) return;
    setDraft('');
    setDeskError(null);
    setScrollToBottomSignal((v) => v + 1);
    if (isRunning) {
      void client
        .steer(activeSessionId, trimmed)
        .then(() => notify(getT().app.steerSent))
        .catch((err: unknown) => {
          setDraft(trimmed);
          setDeskError(classifyClientError(err, getT().app.errors.steer));
        });
    } else {
      void client.sendMessage(activeSessionId, trimmed).catch((err: unknown) => {
        setDraft(trimmed);
        setDeskError(classifyClientError(err, getT().app.errors.send));
      });
    }
  }, [activeSessionId, client, draft, isRunning, notify]);

  const handleFollowUp = useCallback(() => {
    const trimmed = draft.trim();
    if (!trimmed || !activeSessionId) return;
    setDraft('');
    setDeskError(null);
    void client
      .followUp(activeSessionId, trimmed)
      .then(() => notify(getT().app.followUpQueued))
      .catch((err: unknown) => {
        setDraft(trimmed);
        setDeskError(classifyClientError(err, getT().app.errors.followUp));
      });
  }, [activeSessionId, client, draft, notify]);

  const handleForkFromEntry = useCallback(
    async (entryId: string) => {
      if (!activeSessionId) return;
      try {
        await client.forkSession(activeSessionId, entryId);
        setLensOpen(true);
        setLensTab('branches');
        notify(getT().app.forked);
      } catch (err: unknown) {
        setDeskError(classifyClientError(err, getT().app.errors.fork));
      }
    },
    [activeSessionId, client, notify],
  );

  const handleForkCurrent = useCallback(() => {
    const last = entries[entries.length - 1];
    if (last) void handleForkFromEntry(last.id);
  }, [entries, handleForkFromEntry]);

  const ime = useImeTextarea({
    onSubmit: handleSendOrSteer,
    onFollowUp: handleFollowUp,
  });

  const totalTurnCount = useMemo(
    () => Math.max(1, selectedTurnIndex, entries.filter((e) => e.type === 'user').length),
    [entries, selectedTurnIndex],
  );

  /** Runs a DOM state update inside `document.startViewTransition` with `flushSync` when motion is allowed. */
  const runViewTransition = useCallback((apply: () => void) => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const docWithVT = document as Document & {
      startViewTransition?: (cb: () => void) => unknown;
    };
    if (!prefersReduced && typeof docWithVT.startViewTransition === 'function') {
      try {
        docWithVT.startViewTransition(() => {
          flushSync(apply);
        });
        return;
      } catch {
        // Fallback directly if transition is skipped
      }
    }
    apply();
  }, []);

  /** Smoothly toggle 348px sidebar <-> Fullscreen Lens. */
  const setLensExpandedWithTransition = useCallback(
    (next: boolean) => {
      runViewTransition(() => {
        if (next) setLensOpen(true);
        setLensExpanded(next);
      });
    },
    [runViewTransition],
  );

  /** Atomically toggle or close the lens, always clearing `lensExpanded` when closing. */
  const toggleLensVisibility = useCallback(() => {
    if (lensOpen) {
      if (lensExpanded) {
        runViewTransition(() => {
          setLensExpanded(false);
          setLensOpen(false);
        });
      } else {
        setLensExpanded(false);
        setLensOpen(false);
      }
    } else {
      setLensExpanded(false);
      setLensOpen(true);
    }
  }, [lensExpanded, lensOpen, runViewTransition]);

  const closeLens = useCallback(() => {
    if (lensExpanded) {
      runViewTransition(() => {
        setLensExpanded(false);
        setLensOpen(false);
      });
    } else {
      setLensExpanded(false);
      setLensOpen(false);
    }
  }, [lensExpanded, runViewTransition]);

  // Complete M3 + Fullscreen Lens shortcut matrix: ⌘K, ⌘., ⌘⇧. (fullscreen), ⌘⇧F, ⌘⇧R, ⌘,, ←/→ (turn nav), Esc
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const mod = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if (mod && e.shiftKey && (e.key === '.' || e.key === '>')) {
        e.preventDefault();
        setLensExpandedWithTransition(!lensExpanded);
        return;
      }
      if (mod && !e.shiftKey && e.key === '.') {
        e.preventDefault();
        toggleLensVisibility();
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
        return;
      }
      if (mod && !e.shiftKey && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((v) => !v);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        setLensOpen(true);
        setLensTab('rules');
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        handleForkCurrent();
        return;
      }
      // Arrow keys inside a tablist rove between tabs (APG), never switch turns
      const inTabList = target !== null && typeof target.closest === 'function' && target.closest('[role="tablist"]') !== null;
      if (lensExpanded && !isEditable && !commandOpen && !settingsOpen && !diffChange) {
        if (inTabList && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setSelectedTurnIndex((t) => Math.max(1, t - 1));
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          setSelectedTurnIndex((t) => Math.min(totalTurnCount, t + 1));
          return;
        }
        if (e.key === 'Escape' && !isRunning) {
          // Let an open popover/toggletip consume Esc first (WCAG 1.4.13 dismiss) instead of collapsing the lens
          let popoverOpen = false;
          try {
            popoverOpen = document.querySelector(':popover-open') !== null;
          } catch {
            popoverOpen = false;
          }
          if (popoverOpen) return;
          e.preventDefault();
          setLensExpandedWithTransition(false);
          return;
        }
      }
      if (e.key === 'Escape' && isRunning && activeSessionId) {
        const now = e.timeStamp;
        if (now - lastEscRef.current < 500) {
          fixture?.fixture.stopStreamStress();
          void client
            .cancelRun(activeSessionId)
            .catch((err: unknown) => setDeskError(classifyClientError(err, getT().app.errors.stop)));
          setStreamingEntryId(null);
          notify(getT().app.stopped);
          lastEscRef.current = 0;
        } else {
          lastEscRef.current = now;
        }
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [
    activeSessionId,
    client,
    commandOpen,
    diffChange,
    fixture,
    handleForkCurrent,
    isRunning,
    lensExpanded,
    notify,
    setLensExpandedWithTransition,
    settingsOpen,
    toggleLensVisibility,
    totalTurnCount,
  ]);

  const handleCreateSession = async (withFolder: boolean) => {
    try {
      let workspace: string | null = null;
      if (withFolder) {
        workspace = await client.host.pickFolder();
        if (!workspace) return;
      }
      const created = await client.createSession(workspace);
      setDeskError(null);
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      notify(workspace ? t.workspaceSessionCreated(workspace) : t.chatSessionCreated);
    } catch (err: unknown) {
      setDeskError(classifyClientError(err, t.errors.createSession));
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await client.deleteSession(sessionId);
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== sessionId);
        if (sessionId === activeSessionId) {
          setActiveSessionId(next[0]?.id ?? '');
        }
        return next;
      });
      notify(t.sessionDeleted);
    } catch (err: unknown) {
      setDeskError(classifyClientError(err, t.errors.deleteSession));
    }
  };

  const handleChangeTrustMode = async (mode: TrustMode, scope: TrustScope) => {
    if (!activeSessionId) return;
    try {
      await client.setTrustMode(activeSessionId, mode, scope);
      setSessions((prev) =>
        prev.map((s) => (s.id === activeSessionId ? { ...s, trustMode: mode } : s)),
      );
      notify(t.trustModeChanged(t.trustModeNames[mode], t.trustScopeNames[scope]));
    } catch (err: unknown) {
      setDeskError(classifyClientError(err, t.errors.trustMode));
    }
  };

  const handleResolveConfirm = async (id: string, decision: ConfirmDecision): Promise<boolean> => {
    try {
      setConfirmError(null);
      await client.resolveConfirm(id, decision);
      setPendingConfirm(null);
      // Keep daemon FSM authoritative for session trustMode (e.g. if hot rules rejected an upgrade)
      void client
        .listSessions()
        .then(setSessions)
        .catch(() => {});
      notify(
        decision.kind === 'approve'
          ? t.confirmApproved
          : decision.kind === 'edit_and_approve'
            ? t.confirmEdited
            : t.confirmSkipped,
      );
      return true;
    } catch (err: unknown) {
      const classified = classifyClientError(err, t.errors.confirm);
      setConfirmError(classified.message);
      return false;
    }
  };

  const handleUndoTurn = async (turnEntryId: string) => {
    if (!activeSessionId) return;
    try {
      const report = await client.undoTurn(activeSessionId, turnEntryId);
      setLastUndoReport(report);
      setEntries((prev) => {
        const startIdx = prev.findIndex((e) => e.id === turnEntryId);
        if (startIdx < 0) return prev;
        let endIdx = prev.length;
        for (let i = startIdx + 1; i < prev.length; i += 1) {
          if (prev[i].type === 'user') {
            endIdx = i;
            break;
          }
        }
        return prev.map((e, idx) =>
          idx >= startIdx && idx < endIdx && e.changes
            ? {
                ...e,
                changes: e.changes.map((c) =>
                  c.source === 'starvessel' ? { ...c, reverted: true } : c,
                ),
              }
            : e,
        );
      });
      notify(t.undone(report.restoredFiles.length, report.skippedExternal.length));
    } catch (err: unknown) {
      setDeskError(classifyClientError(err, t.errors.undo));
    }
  };

  const handleSaveRule = async (rule: Rule) => {
    try {
      await client.saveRule(rule);
      setRules((prev) => {
        const exists = prev.some((r) => r.id === rule.id);
        return exists ? prev.map((r) => (r.id === rule.id ? rule : r)) : [...prev, rule];
      });
      notify(t.ruleSaved(rule.name));
    } catch (err: unknown) {
      setDeskError(classifyClientError(err, t.errors.saveRule));
    }
  };

  const handleSaveSteerAsRule = async (text: string) => {
    const newRule: Rule = {
      id: `user-rule-${Date.now().toString(16).slice(-4)}`,
      name: text.slice(0, 22) || t.defaultRuleName,
      slot: 'before_prompt',
      scope: 'global',
      enabled: true,
      actionKind: 'add_context',
      description: text,
    };
    await handleSaveRule(newRule);
    setLensOpen(true);
    setLensTab('rules');
  };

  const handleJumpToEntry = (entry: SessionEntry) => {
    if (entry.turn_index) setSelectedTurnIndex(entry.turn_index);
    const el = document.querySelector(`[data-entry-id="${CSS.escape(entry.id)}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleUpdateNotes = async (notes: string[]) => {
    if (!activeSessionId) return;
    try {
      await client.setNotes(activeSessionId, notes);
      setEntries((prev) => {
        const newNotesEntry: SessionEntry = {
          id: `e_notes_${Date.now().toString(16)}`,
          parent: prev[prev.length - 1]?.id ?? null,
          ts: Math.floor(Date.now() / 1000),
          type: 'notes',
          items: notes,
        };
        return [...prev, newNotesEntry];
      });
      notify(t.notesUpdated);
    } catch (err: unknown) {
      setDeskError(classifyClientError(err, t.errors.updateNotes));
    }
  };

  const handlePeerAction = (track: PeerTrackUpdate, action: 'confirm' | 'stop') => {
    if (action === 'stop') {
      if (activeSessionId) {
        void client.cancelRun(activeSessionId).catch(() => {});
      }
      setEntries((prev) =>
        prev.map((e) =>
          e.peer_track?.trackId === track.trackId
            ? {
                ...e,
                peer_track: {
                  ...e.peer_track,
                  status: 'cancelled',
                  pendingConfirmLabel: undefined,
                  progressText: t.peerCancelledProgress,
                },
              }
            : e,
        ),
      );
      notify(t.peerInterruptSent(track.peerName));
    } else {
      if (pendingConfirm) {
        const card =
          document.querySelector<HTMLElement>('[data-testid="confirm-card-full"]') ??
          document.querySelector<HTMLElement>('[data-testid="ime-confirm-bar-40px"]');
        card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const approveBtn = document.querySelector<HTMLButtonElement>('[data-testid="confirm-approve-btn"]');
        approveBtn?.focus();
        return;
      }
      if (fixture) {
        setConfirmError(null);
        setPendingConfirm({
          id: `cfm_peer_${track.trackId}`,
          sessionId: activeSessionId,
          toolName: `${track.peerName}:exec`,
          title: fixtureText(
            `外部协同确认 · ${track.peerName} 请求运行命令`,
            `External agent confirmation · ${track.peerName} asks to run a command`,
          ),
          commandOrPath: 'npm test -- payment',
          argsJson: JSON.stringify({ command: 'npm test -- payment', cwd: track.handoffDir }, null, 2),
          trustMode: activeSession.trustMode,
          reason: fixtureText(
            '所有外部 Peer 回调均透出至主工作台统一确认，绝不背后静默放行。',
            'Every external peer callback surfaces on the desk for one confirmation; nothing is allowed silently behind your back.',
          ),
        });
      }
    }
  };

  return (
    <div className="sv-desk-shell">
      {/* 2px Top Edge Status Filament — SOLE looping animation in the app */}
      <StatusFilament state={filamentState} label={beat.headline} />

      {/* Session rail | main | context ruler (the ruler grows into the Lens; ⌘⇧. takes the whole desk) */}
      <div
        className="sv-desk-columns"
        data-rail-collapsed={railCollapsed ? 'true' : 'false'}
        data-lens-open={lensOpen ? 'true' : 'false'}
        data-lens-expanded={lensOpen && lensExpanded ? 'true' : 'false'}
        data-mac-overlay={macOverlay ? 'true' : 'false'}
      >
        {!(lensOpen && lensExpanded) && (
          <LeftRail
            collapsed={railCollapsed}
            onToggleCollapse={() => setRailCollapsed((v) => !v)}
            sessions={sessions}
            activeSessionId={activeSession.id}
            activeWorkspace={activeSession.workspace}
            onSelectSession={setActiveSessionId}
            onCreateSession={(withFolder) => void handleCreateSession(withFolder)}
            onDeleteSession={(id) => void handleDeleteSession(id)}
            onSearch={(q) => client.searchSessions(q)}
            activeTrustMode={activeSession.trustMode}
            trustScope={trustScope}
            onChangeTrustScope={setTrustScope}
            onChangeTrustMode={(m, sc) => void handleChangeTrustMode(m, sc)}
            resolvedTheme={resolvedTheme}
            onToggleTheme={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
            onOpenSettings={() => setSettingsOpen(true)}
            macOverlay={macOverlay}
          />
        )}

        {!(lensOpen && lensExpanded) && (
          <main className="flex flex-col min-w-0 min-h-0" aria-label={t.mainAria}>
            <TopBar
              session={activeSession}
              onOpenCommandPalette={() => setCommandOpen(true)}
              onRevealWorkspace={() => {
                if (activeSession.workspace) {
                  void client.host
                    .revealPath(activeSession.workspace)
                    .then(() => notify(t.workspaceRevealed(activeSession.workspace ?? '')))
                    .catch((err: unknown) => setDeskError(classifyClientError(err, t.errors.revealWorkspace)));
                }
              }}
              onPickWorkspace={() => void handleCreateSession(true)}
            />

            {spikeOpen && (
              <M0SpikePanel
                client={client}
                fpsStats={fpsStats}
                isStreamingStress={streamingEntryId !== null}
                onStartStress={() => {
                  if (fixture && activeSessionId) {
                    fixture.fixture.startStreamStress(activeSessionId, 200, 640);
                  } else {
                    notify(t.stressNeedsFixture);
                  }
                }}
                onStopStress={() => {
                  fixture?.fixture.stopStreamStress();
                  if (activeSessionId) void client.cancelRun(activeSessionId).catch(() => {});
                  setStreamingEntryId(null);
                }}
                isComposing={ime.isComposing}
                imeTelemetry={ime.telemetry}
                onToggleSimComposing={() => {
                  const next = !ime.isComposing;
                  if (next && !pendingConfirm && fixture && activeSessionId) {
                    fixture.fixture.triggerDemoConfirm(activeSessionId, false);
                  }
                  ime.setSimulatedComposing(next, 'zhongwen');
                }}
                onTriggerHighImpactConfirm={() => {
                  if (fixture && activeSessionId) {
                    fixture.fixture.triggerDemoConfirm(activeSessionId, true);
                  }
                }}
                onClose={() => setSpikeOpen(false)}
                onNotify={notify}
              />
            )}

            {!sessionsLoading && !hasSessions ? (
              <EmptyDeskState
                client={client}
                onCreateWorkspaceSession={() => void handleCreateSession(true)}
                onCreateChatSession={() => void handleCreateSession(false)}
                onOpenSettings={() => setSettingsOpen(true)}
              />
            ) : (
              <TurnStream
                sessionId={activeSession.id}
                entries={entries}
                sessionJsonlPath={activeSession.jsonlPath}
                streamingEntryId={streamingEntryId}
                isRunning={isRunning}
                selectedTurnIndex={selectedTurnIndex}
                lastUndoReport={lastUndoReport}
                scrollToBottomSignal={scrollToBottomSignal}
                openNotesSignal={openNotesSignal}
                onDismissUndoReport={() => setLastUndoReport(null)}
                onSelectTurn={setSelectedTurnIndex}
                onForkFromEntry={(id) => void handleForkFromEntry(id)}
                onUndoTurn={(id) => void handleUndoTurn(id)}
                onSaveSteerAsRule={(text) => void handleSaveSteerAsRule(text)}
                onOpenDiff={setDiffChange}
                onUpdateNotes={(notes) => void handleUpdateNotes(notes)}
                onPeerAction={handlePeerAction}
                client={client}
                onNotify={notify}
                onError={(err, fallback) => setDeskError(classifyClientError(err, fallback))}
              />
            )}

            <Composer
              draft={draft}
              onDraftChange={setDraft}
              isRunning={isRunning}
              hasMessages={entries.some((e) => e.type === 'user')}
              notesCount={getLatestNotes(entries).length}
              disabled={!hasSessions}
              workspace={activeSession.workspace}
              trustMode={activeSession.trustMode}
              pendingConfirm={pendingConfirm}
              confirmError={confirmError}
              deskError={deskError}
              isComposing={ime.isComposing}
              compositionBuffer={ime.compositionBuffer}
              lastTelemetry={ime.telemetry[0]}
              onCompositionStart={ime.handleCompositionStart}
              onCompositionUpdate={ime.handleCompositionUpdate}
              onCompositionEnd={ime.handleCompositionEnd}
              onKeyDown={ime.handleKeyDown}
              onSubmit={handleSendOrSteer}
              onFollowUp={handleFollowUp}
              onCancelRun={() => {
                fixture?.fixture.stopStreamStress();
                if (activeSessionId) void client.cancelRun(activeSessionId).catch(() => {});
                setStreamingEntryId(null);
              }}
              onResolveConfirm={handleResolveConfirm}
              onDismissError={() => setDeskError(null)}
              onOpenSettings={() => setSettingsOpen(true)}
              onRetryRefresh={() => void refreshSessionsAndRules()}
              onPickWorkspace={() => void handleCreateSession(true)}
              onOpenNotes={hasSessions ? () => setOpenNotesSignal((v) => v + 1) : undefined}
            />
          </main>
        )}

        {!lensOpen && (
          <ContextGauge
            context={context}
            beat={beat}
            isRunning={isRunning}
            pendingConfirm={pendingConfirm}
            onOpenLens={toggleLensVisibility}
          />
        )}

        {lensOpen && (
          <LuminousLens
            session={activeSession}
            entries={entries}
            beat={beat}
            context={context}
            rules={rules}
            selectedTurnIndex={selectedTurnIndex}
            isRunning={isRunning}
            pendingConfirm={pendingConfirm}
            expanded={lensExpanded}
            macOverlay={macOverlay}
            activeTab={lensTab}
            onChangeTab={setLensTab}
            onToggleExpand={() => setLensExpandedWithTransition(!lensExpanded)}
            onSelectTurn={setSelectedTurnIndex}
            onClose={closeLens}
            onRevealJsonl={() => {
              void client.host
                .revealPath(activeSession.jsonlPath)
                .then(() => notify(t.jsonlRevealed(activeSession.jsonlPath)))
                .catch((err: unknown) => setDeskError(classifyClientError(err, t.errors.revealJsonl)));
            }}
            onUpdateNotes={(notes) => void handleUpdateNotes(notes)}
            onRevealPath={(path) => {
              void client.host
                .revealPath(path)
                .then(() => notify(t.fileRevealed(path)))
                .catch((err: unknown) => setDeskError(classifyClientError(err, t.errors.revealFile)));
            }}
            onForkCurrent={handleForkCurrent}
            onForkFromEntry={(id) => void handleForkFromEntry(id)}
            onJumpToEntry={handleJumpToEntry}
            onSaveRule={(r) => void handleSaveRule(r)}
          />
        )}
      </div>

      {/* Native <dialog> overlays */}
      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        resolvedTheme={resolvedTheme}
        lensOpen={lensOpen}
        spikeOpen={spikeOpen}
        onToggleTheme={toggleTheme}
        onToggleLens={toggleLensVisibility}
        onToggleSpike={() => setSpikeOpen((v) => !v)}
        onCreateWorkspaceSession={() => void handleCreateSession(true)}
        onCreateChatSession={() => void handleCreateSession(false)}
        onForkCurrent={handleForkCurrent}
        onOpenRules={() => {
          setLensOpen(true);
          setLensTab('rules');
        }}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        client={client}
        themePreference={themePreference}
        onSetTheme={setTheme}
        onNotify={notify}
      />

      <DiffDialog change={diffChange} onClose={() => setDiffChange(null)} />

      {/* Centralized polite status live region / subtle notification toast */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="fixed top-[60px] left-1/2 -translate-x-1/2 z-50 pointer-events-none"
      >
        {toastMessage && (
          <div
            data-testid="desk-toast"
            className="sv-card px-4 py-2.5 text-[13px] pointer-events-auto"
          >
            {toastMessage}
          </div>
        )}
      </div>
    </div>
  );
}
export default App;
