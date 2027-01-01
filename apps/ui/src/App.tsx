import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  isMacDesktopOverlay,
  type ConfirmDecision,
  type ContextSnapshot,
  type CoreClient,
  type FileChangeItem,
  type LoopBeat,
  type Rule,
  type ServerEvent,
  type SessionEntry,
  type SessionSummary,
  type TrustMode,
  type TrustScope,
} from './core/client';
import type { FixtureCoreClient } from './core/fixture-client';
import {
  sessionReducer,
  emptySession,
  indexTurns,
  classifyClientError,
  offlineError,
  isAbnormalDoneBeat,
  type DeskError,
  type Inspection,
} from './core/stream-reducer';
import { useImeTextarea } from './hooks/useImeTextarea';
import { useTheme } from './hooks/useTheme';
import { getT, useT, type Messages } from './i18n';
import { ModelPicker } from './components/ModelPicker';
import { Composer } from './components/Composer';
import { DiffDialog } from './components/DiffDialog';
import { EmptyDeskState } from './components/EmptyDeskState';
import { LeftRail } from './components/LeftRail';
import { M0SpikePanel } from './components/M0SpikePanel';
import { PortholeDrawer, type PortholeTab } from './components/PortholeDrawer';
import { SettingsDialog } from './components/SettingsDialog';
import { StatusFilament } from './components/StatusFilament';
import { TopBar } from './components/TopBar';
import { TurnStream, type TurnStreamHandle } from './components/TurnStream';
import { requestMeter } from './components/request-history';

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

function lastDurableId(entries: SessionEntry[]) {
  return entries.findLast((e) => e.type !== 'meta' && !e.synthetic)?.id ?? null;
}

const IDLE_BEAT: LoopBeat = {
  turnIndex: 1,
  stepIndex: 1,
  stage: 'next',
  state: 'idle',
  headline: '',
};

export function App({ client }: { client: CoreClient }) {
  const fixture = import.meta.env.DEV && client.mode === 'fixture' ? (client as FixtureCoreClient) : null;
  const macOverlay = useMemo(() => isMacDesktopOverlay(), []);

  const {
    preference: themePreference,
    resolved: resolvedTheme,
    setPreference: setTheme,
  } = useTheme();

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const destinationDialog = useRef<HTMLDialogElement>(null);
  const [openedId, setOpenedId] = useState('');
  const [connection, setConnection] = useState(0);
  const [rules, setRules] = useState<Rule[]>([]);
  const t = useT().app;
  const [session, dispatch] = useReducer(sessionReducer, emptySession);
  const { entries, beat: beatState = IDLE_BEAT, context: contextState = EMPTY_CONTEXT,
    pendingConfirm, confirmError, streamingEntryId, lastUndoReport } = session;
  const turns = useMemo(() => indexTurns(entries), [entries]);
  const selectedTurnIndex = session.selection ?? (turns.current.number || 1);
  const setSelectedTurnIndex = (selection: number, inspection?: Inspection) => dispatch({ kind: 'select', selection, inspection });
  const streamRef = useRef<TurnStreamHandle>(null);
  const beat = useMemo(
    () => (beatState === IDLE_BEAT ? { ...IDLE_BEAT, headline: t.ready } : beatState),
    [beatState, t],
  );
  const context = useMemo(
    () => (contextState === EMPTY_CONTEXT ? localizedEmptyContext(t) : contextState),
    [contextState, t],
  );
  const latest = turns.current.assistant;
  const topContext = beat.state === 'reasoning' ? { ...context, cachedTokens: 0, cacheHitRatio: 0 }
    : latest?.context ? { ...context, ...requestMeter(latest) } : context;
  const [deskError, setDeskError] = useState<DeskError | null>(null);
  const [trustScope, setTrustScope] = useState<TrustScope>('workspace');

  const [railCollapsed, setRailCollapsed] = useState(false);
  const [portholeOpen, setPortholeOpen] = useState(false);
  const [portholeTab, setPortholeTab] = useState<PortholeTab>('inspect');
  const [modelOpen, setModelOpen] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [settingsProvider, setSettingsProvider] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [diffChange, setDiffChange] = useState<FileChangeItem | null>(null);
  const [draft, setDraft] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [scrollToBottomSignal, setScrollToBottomSignal] = useState(0);
  const [openNotesSignal, setOpenNotesSignal] = useState(0);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEscRef = useRef<number | null>(null);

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
        model: 'deepseek-flash',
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

  const modelLocked = !hasSessions || openedId !== activeSessionId || isRunning || Boolean(pendingConfirm)
    || !['idle', 'done'].includes(beat.state);
  useEffect(() => { setModelOpen(false); }, [activeSessionId, modelLocked]);

  const filamentState: 'idle' | 'active' | 'paused' = isRunning
    ? 'active'
    : pendingConfirm
      ? 'paused'
      : 'idle';

  // Initial load of sessions and rules
  useEffect(() => {
    void refreshSessionsAndRules();
  }, [refreshSessionsAndRules]);

  // A lost daemon takes its runs with it. Keep the transcript and draft on screen.
  useEffect(
    () =>
      client.onDisconnect(() => {
        setOpenedId('');
        dispatch({ kind: 'offline' });
        setSessions((prev) => prev.map((s) => ({ ...s, active: false, needsAttention: false })));
        setDeskError(offlineError());
      }),
    [client],
  );

  const reconnect = useCallback(async () => {
    try {
      await client.reconnect();
    } catch (err: unknown) {
      setDeskError(classifyClientError(err, getT().app.errors.listSessions));
      return;
    }
    // Reopening the session replays its history and subscribes to the new daemon.
    setConnection((n) => n + 1);
    void refreshSessionsAndRules();
  }, [client, refreshSessionsAndRules]);

  // Open session entries & subscribe to live ServerEvent stream
  useEffect(() => {
    setOpenedId('');
    dispatch({ kind: 'open', sessionId: activeSessionId, entries: [] });
    if (!activeSessionId) return;

    let alive = true;
    let unsubscribe: (() => void) | null = null;

    const handleEvent = (ev: ServerEvent) => {
      if (!alive || ev.sessionId !== activeSessionId) return;
      dispatch(ev);
      if (ev.kind === 'loop_beat' && ev.beat.state === 'done') {
        if (isAbnormalDoneBeat(ev.beat)) {
          setDeskError(classifyClientError(ev.beat.rationale, getT().app.errors.runAbnormal));
        }
        void client.listSessions().then((list) => { if (alive) setSessions(list); }).catch(() => {});
      } else if (ev.kind === 'hook_applied') {
        const t = getT().app;
        notify(ev.hook.kind === 'run' ? t.hookRan(ev.hook.ruleName) : t.hookReminded(ev.hook.ruleName));
      }
    };

    void client
      .openSession(activeSessionId)
      .then(async (list) => {
        if (!alive) return;
        dispatch({ kind: 'open', sessionId: activeSessionId, entries: list });
        setDeskError(null);
        const unsub = await client.subscribe(activeSessionId, lastDurableId(list), handleEvent);
        if (!alive) {
          unsub();
          return;
        }
        unsubscribe = unsub;
        setOpenedId(activeSessionId);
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
  }, [activeSessionId, client, connection, notify]);

  const previousTurn = turns.current.user;
  const sendDraft = useCallback((confirmed: boolean) => {
    const trimmed = draft.trim();
    if (savingModel || !trimmed || !activeSessionId || openedId !== activeSessionId) return;
    if (!isRunning && !confirmed && previousTurn && previousTurn.provider !== activeSession.provider) {
      destinationDialog.current?.showModal();
      return;
    }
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
      const expected = { provider: activeSession.provider ?? '', model: activeSession.model };
      void client.sendMessage(activeSessionId, trimmed, undefined, expected).catch((err: unknown) => {
        setDraft(trimmed);
        setDeskError(classifyClientError(err, getT().app.errors.send));
      });
    }
  }, [activeSessionId, openedId, activeSession.provider, activeSession.model, savingModel, previousTurn, client, draft, isRunning, notify]);
  const handleSendOrSteer = useCallback(() => sendDraft(false), [sendDraft]);

  const handleForkFromEntry = useCallback(
    async (entryId: string) => {
      if (!activeSessionId) return;
      try {
        await client.forkSession(activeSessionId, entryId);
        setPortholeOpen(true);
        setPortholeTab('branches');
        notify(getT().app.forked);
      } catch (err: unknown) {
        setDeskError(classifyClientError(err, getT().app.errors.fork));
      }
    },
    [activeSessionId, client, notify],
  );

  const handleForkCurrent = useCallback(() => {
    const id = lastDurableId(entries);
    if (id) void handleForkFromEntry(id);
  }, [entries, handleForkFromEntry]);

  const ime = useImeTextarea({
    onSubmit: handleSendOrSteer,
  });

  const togglePorthole = useCallback(() => {
    if (!portholeOpen && session.inspection) dispatch({ kind: 'select', selection: selectedTurnIndex });
    setPortholeOpen((v) => !v);
  }, [portholeOpen, session.inspection, selectedTurnIndex]);

  const closePorthole = useCallback(() => {
    setPortholeOpen(false);
  }, []);

  useEffect(() => { lastEscRef.current = null; }, [isRunning, activeSessionId, settingsOpen, diffChange]);

  // Core shortcut matrix: ⌘. (Porthole), ⌘⇧F (fork), ⌘⇧R (rules), ⌘, (settings), Esc
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (destinationDialog.current?.open || e.isComposing || e.keyCode === 229) return;
      const mod = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if (mod && !e.shiftKey && e.key === '.') {
        e.preventDefault();
        togglePorthole();
        return;
      }
      if (mod && !e.shiftKey && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((v) => !v);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        setPortholeOpen(true);
        setPortholeTab('rules');
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        handleForkCurrent();
        return;
      }
      if (e.key === 'Escape' && portholeOpen && !isRunning && !isEditable && !settingsOpen && !diffChange) {
        let popoverOpen = false;
        try {
          popoverOpen = document.querySelector(':popover-open') !== null;
        } catch {
          popoverOpen = false;
        }
        if (!popoverOpen) {
          e.preventDefault();
          closePorthole();
          return;
        }
      }
      if (e.key === 'Escape' && !settingsOpen && !diffChange && !e.repeat && isRunning && activeSessionId) {
        const now = e.timeStamp;
        if (lastEscRef.current !== null && now - lastEscRef.current < 500) {
          void client
            .cancelRun(activeSessionId)
            .catch((err: unknown) => setDeskError(classifyClientError(err, getT().app.errors.stop)));
          notify(getT().app.stopped);
          lastEscRef.current = null;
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
    closePorthole,
    diffChange,
    handleForkCurrent,
    isRunning,
    notify,
    portholeOpen,
    settingsOpen,
    togglePorthole,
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
      await client.resolveConfirm(id, decision);
      dispatch({ kind: 'decision', id });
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
      dispatch({ kind: 'decision', id, error: classified.message });
      return false;
    }
  };

  const handleUndoTurn = async (turnEntryId: string) => {
    if (!activeSessionId) return;
    try {
      const report = await client.undoTurn(activeSessionId, turnEntryId);
      dispatch({ kind: 'undo', sessionId: activeSessionId, userId: turnEntryId, report });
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
      id: crypto.randomUUID(),
      name: text.slice(0, 22) || t.defaultRuleName,
      slot: 'before_prompt',
      scope: 'global',
      enabled: true,
      actionKind: 'add_context',
      description: text,
    };
    await handleSaveRule(newRule);
    setPortholeOpen(true);
    setPortholeTab('rules');
  };

  const handleJumpToEntry = (entry: SessionEntry, hookId?: string) => {
    const number = turns.nodes.get(entry.id)?.number;
    if (entry.type === 'user' && number) setSelectedTurnIndex(number);
    streamRef.current?.reveal(entry.id, hookId);
  };

  const handleUpdateNotes = async (notes: string[]) => {
    if (!activeSessionId) return;
    try {
      await client.setNotes(activeSessionId, notes);
      notify(t.notesUpdated);
    } catch (err: unknown) {
      setDeskError(classifyClientError(err, t.errors.updateNotes));
    }
  };

  return (
    <div className="sv-desk-shell">
      {/* 2px Top Edge Status Filament — SOLE looping animation in the app */}
      <StatusFilament state={filamentState} label={beat.headline} />

      {/* Quiet two-column desk at rest (224px rail | main); ⌘. slides open the 380px Porthole drawer */}
      <div
        className="sv-desk-columns"
        data-rail-collapsed={railCollapsed ? 'true' : 'false'}
        data-porthole-open={portholeOpen ? 'true' : 'false'}
        data-mac-overlay={macOverlay ? 'true' : 'false'}
      >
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

        <main className="flex flex-col min-w-0 min-h-0" aria-label={t.mainAria}>
          <TopBar
            session={activeSession}
            context={topContext}
            portholeOpen={portholeOpen}
            hasPendingConfirm={Boolean(pendingConfirm)}
            onTogglePorthole={togglePorthole}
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

          {import.meta.env.DEV && fixture && new URLSearchParams(window.location.search).get('spike') === '1' && (
            <M0SpikePanel client={fixture} sessionId={activeSessionId} />
          )}

          {!sessionsLoading && !hasSessions ? (
            <EmptyDeskState
              settingsOpen={settingsOpen}
              client={client}
              onCreateWorkspaceSession={() => void handleCreateSession(true)}
              onCreateChatSession={() => void handleCreateSession(false)}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          ) : (
            <TurnStream
              ref={streamRef}
              sessionId={activeSession.id}
              entries={entries}
              turns={turns}
              sessionJsonlPath={activeSession.jsonlPath}
              streamingEntryId={streamingEntryId}
              isRunning={isRunning}
              selectedTurnIndex={selectedTurnIndex}
              lastUndoReport={lastUndoReport}
              scrollToBottomSignal={scrollToBottomSignal}
              openNotesSignal={openNotesSignal}
              onDismissUndoReport={() => dispatch({ kind: 'dismiss_undo' })}
              onSelectTurn={setSelectedTurnIndex}
              onInspectEntry={target => {
                const node = turns.nodes.get(target.entryId);
                if (!node?.number) return;
                setSelectedTurnIndex(node.number, node.user?.id === target.entryId ? undefined : target);
                setPortholeOpen(true);
                setPortholeTab('inspect');
              }}
              onForkFromEntry={(id) => void handleForkFromEntry(id)}
              onUndoTurn={(id) => void handleUndoTurn(id)}
              onRecoverInput={(text) => setDraft((prev) => prev ? prev + '\n' + text : text)}
              onSaveSteerAsRule={(text) => void handleSaveSteerAsRule(text)}
              onOpenDiff={setDiffChange}
              onUpdateNotes={(notes) => void handleUpdateNotes(notes)}
              client={client}
              onNotify={notify}
              onError={(err, fallback) => setDeskError(classifyClientError(err, fallback))}
            />
          )}

          <Composer
            modelPicker={hasSessions && (
              <ModelPicker key={activeSession.id} client={client} session={activeSession} entries={entries}
                open={modelOpen} locked={modelLocked || ime.isComposing} saving={savingModel} settingsOpen={settingsOpen}
                onOpen={setModelOpen}
                onSettings={(id) => { setSettingsProvider(id); setSettingsOpen(true); }}
                onSelect={async (target) => {
                  setSavingModel(true);
                  try {
                    const next = await client.setSessionModel(activeSession.id, target);
                    setSessions((rows) => rows.map((row) => row.id === activeSession.id ? { ...row, ...next } : row));
                    setDeskError(null);
                  } finally {
                    setSavingModel(false);
                  }
                }}
              />
            )}
            draft={draft}
            onDraftChange={setDraft}
            isRunning={isRunning}
            hasMessages={entries.some((e) => e.type === 'user')}
            notesCount={turns.current.notes.length}
            disabled={savingModel || !hasSessions || openedId !== activeSessionId}
            trustMode={activeSession.trustMode}
            pendingConfirm={pendingConfirm}
            confirmError={confirmError}
            deskError={deskError}
            isComposing={ime.isComposing}
            compositionBuffer={ime.compositionBuffer}
            onCompositionStart={ime.handleCompositionStart}
            onCompositionUpdate={ime.handleCompositionUpdate}
            onCompositionEnd={ime.handleCompositionEnd}
            onKeyDown={ime.handleKeyDown}
            onSubmit={handleSendOrSteer}
            onCancelRun={() => {
              if (activeSessionId) void client.cancelRun(activeSessionId).catch(() => {});
            }}
            onResolveConfirm={handleResolveConfirm}
            onDismissError={() => setDeskError(null)}
            onOpenSettings={() => { setSettingsProvider(activeSession.provider); setSettingsOpen(true); }}
            onReconnect={() => void reconnect()}
            onCreateWorkspaceSession={hasSessions && !activeSession.workspace ? () => void handleCreateSession(true) : undefined}
            onOpenNotes={hasSessions ? () => setOpenNotesSignal((v) => v + 1) : undefined}
          />
        </main>

        {portholeOpen && (
          <PortholeDrawer
            session={activeSession}
            entries={entries}
            beat={beat}
            context={context}
            turns={turns}
            rules={rules}
            selectedTurnIndex={selectedTurnIndex}
            inspection={session.inspection}
            pendingHooks={session.pendingHooks}
            isRunning={isRunning}
            pendingConfirm={pendingConfirm}
            activeTab={portholeTab}
            onChangeTab={setPortholeTab}
            onSelectTurn={setSelectedTurnIndex}
            onClose={closePorthole}
            onRevealJsonl={() => {
              void client.host
                .revealPath(activeSession.jsonlPath)
                .then(() => notify(t.jsonlRevealed(activeSession.jsonlPath)))
                .catch((err: unknown) => setDeskError(classifyClientError(err, t.errors.revealJsonl)));
            }}
            onRevealPath={(path) => {
              void client.host
                .revealPath(path)
                .then(() => notify(t.fileRevealed(path)))
                .catch((err: unknown) => setDeskError(classifyClientError(err, t.errors.revealFile)));
            }}
            onForkCurrent={handleForkCurrent}
            onJumpToEntry={handleJumpToEntry}
            onSaveRule={(r) => void handleSaveRule(r)}
          />
        )}
      </div>

      {/* Native <dialog> overlays */}
      <dialog key={activeSessionId} ref={destinationDialog} className="sv-dialog" aria-labelledby="destination-title">
        <div className="p-5 text-sm">
          <h2 id="destination-title" className="m-0 text-sm font-semibold">{t.confirmProvider}</h2>
          <p className="my-3 break-all">{t.providerChange(previousTurn?.provider, activeSession.provider ?? '', activeSession.model)}</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="sv-btn sv-btn-line" onClick={() => destinationDialog.current?.close()}>
              {t.cancelSend}
            </button>
            <button type="button" className="sv-btn sv-btn-ink" onClick={() => {
              destinationDialog.current?.close();
              sendDraft(true);
            }}>
              {t.confirmSend}
            </button>
          </div>
        </div>
      </dialog>
      <SettingsDialog
        open={settingsOpen}
        initialProvider={settingsProvider}
        macOverlay={macOverlay}
        onClose={() => { setSettingsOpen(false); setSettingsProvider(undefined); }}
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
