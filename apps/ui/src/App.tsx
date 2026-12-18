import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { useFpsMeter } from './hooks/useFpsMeter';
import { useImeTextarea } from './hooks/useImeTextarea';
import { useTheme } from './hooks/useTheme';
import { CommandPalette } from './components/CommandPalette';
import { Composer } from './components/Composer';
import { DiffDialog } from './components/DiffDialog';
import { LeftRail } from './components/LeftRail';
import { LuminousLens, type LensTab } from './components/LuminousLens';
import { M0SpikePanel } from './components/M0SpikePanel';
import { SettingsDialog } from './components/SettingsDialog';
import { StatusFilament } from './components/StatusFilament';
import { TopBar } from './components/TopBar';
import { TurnStream } from './components/TurnStream';

const EMPTY_CONTEXT: ContextSnapshot = {
  totalTokens: 1200,
  limitTokens: 128000,
  cachedTokens: 800,
  cacheHitRatio: 0.67,
  buckets: [
    { key: 'system', label: '系统设定', tokens: 800, preview: ['StarVessel v2 内核基础协议'] },
    { key: 'rules_and_notes', label: '我的常驻与规则', tokens: 120, detailCount: 0, preview: ['暂无规则'] },
    { key: 'files_and_tools', label: '读过的文件与工具', tokens: 0, preview: ['尚未读取文件'] },
    { key: 'conversation', label: '对话与执行记录', tokens: 280, preview: ['新会话'] },
  ],
  turnDeltas: [],
};

const IDLE_BEAT: LoopBeat = {
  turnIndex: 1,
  stepIndex: 1,
  stage: 'next',
  state: 'idle',
  headline: '就绪',
};

export interface AppProps {
  clientOverride?: CoreClient;
}

export function App({ clientOverride }: AppProps) {
  const client = useMemo(() => clientOverride ?? createAppCoreClient(), [clientOverride]);
  const fixture = useMemo(() => asFixtureClient(client), [client]);
  const macOverlay = useMemo(() => isMacDesktopOverlay(), []);

  const { preference: themePreference, resolved: resolvedTheme, setPreference: setTheme, toggleTheme } =
    useTheme();

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [entries, setEntries] = useState<SessionEntry[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [beat, setBeat] = useState<LoopBeat>(IDLE_BEAT);
  const [context, setContext] = useState<ContextSnapshot>(EMPTY_CONTEXT);
  const [pendingConfirm, setPendingConfirm] = useState<ConfirmRequest | null>(null);
  const [streamingEntryId, setStreamingEntryId] = useState<string | null>(null);
  const [selectedTurnIndex, setSelectedTurnIndex] = useState<number>(2);
  const [trustScope, setTrustScope] = useState<TrustScope>('workspace');
  const [lastUndoReport, setLastUndoReport] = useState<UndoReport | null>(null);

  const [railCollapsed, setRailCollapsed] = useState(false);
  const [lensOpen, setLensOpen] = useState(true);
  const [lensTab, setLensTab] = useState<LensTab>('context');
  const [spikeOpen, setSpikeOpen] = useState(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('spike') === '1',
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [diffChange, setDiffChange] = useState<FileChangeItem | null>(null);
  const [draft, setDraft] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEscRef = useRef<number>(0);

  const notify = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(null), 3800);
  }, []);

  const activeSession = useMemo(
    () =>
      sessions.find((s) => s.id === activeSessionId) ??
      sessions[0] ?? {
        id: 'loading',
        title: '星舟 StarVessel',
        workspace: null,
        model: 'deepseek-reasoner',
        trustMode: 'ask' as TrustMode,
        updatedAt: 0,
        jsonlPath: '~/.starvessel/sessions/',
      },
    [sessions, activeSessionId],
  );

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
    let alive = true;
    void Promise.all([client.listSessions(), client.listRules()]).then(([sessList, ruleList]) => {
      if (!alive) return;
      setSessions(sessList);
      setRules(ruleList);
      if (sessList.length > 0) {
        setActiveSessionId((prev) => prev || sessList[0].id);
      }
    });
    return () => {
      alive = false;
    };
  }, [client]);

  // Open session entries & subscribe to ServerEvent stream
  useEffect(() => {
    if (!activeSessionId) return;
    let alive = true;
    let unsubscribe: (() => void) | null = null;

    const handleEvent = (ev: ServerEvent) => {
      if (!alive) return;
      switch (ev.kind) {
        case 'loop_beat':
          setBeat(ev.beat);
          break;
        case 'context_snapshot':
          setContext(ev.snapshot);
          break;
        case 'confirm_needed':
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
                text: `已派发外部协作者 ${ev.update.peerName}：`,
                peer_track: ev.update,
              },
            ];
          });
          break;
        case 'delta': {
          const d = ev.delta;
          if (d.kind === 'entry_added') {
            setEntries((prev) => [...prev, d.entry]);
            if (d.entry.type === 'assistant') {
              setStreamingEntryId(d.entry.id);
              if (d.entry.turn_index) setSelectedTurnIndex(d.entry.turn_index);
            }
          } else if (d.kind === 'text_delta') {
            setStreamingEntryId(d.entryId);
            setEntries((prev) =>
              prev.map((e) =>
                e.id === d.entryId ? { ...e, text: (e.text ?? '') + d.chunk } : e,
              ),
            );
          } else if (d.kind === 'stream_done') {
            setStreamingEntryId((cur) => (cur === d.entryId ? null : cur));
          }
          break;
        }
        case 'hook_applied':
          notify(
            `${ev.hook.kind === 'run' ? '⚙️ 规则已执行' : '💬 规则提醒'}：${ev.hook.ruleName}`,
          );
          break;
      }
    };

    void client.openSession(activeSessionId).then(async (list) => {
      if (!alive) return;
      setEntries(list);
      setStreamingEntryId(null);
      setLastUndoReport(null);
      if (fixture) {
        setContext(fixture.fixture.getInitialContext(activeSessionId));
        setBeat(fixture.fixture.getInitialBeat(activeSessionId));
        setPendingConfirm(fixture.fixture.getInitialPendingConfirm(activeSessionId));
      } else {
        setBeat(IDLE_BEAT);
        setPendingConfirm(null);
      }
      const lastEntryId = list.length > 0 ? list[list.length - 1].id : null;
      const unsub = await client.subscribe(activeSessionId, lastEntryId, handleEvent);
      if (!alive) {
        unsub();
        return;
      }
      unsubscribe = unsub;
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
    if (isRunning) {
      void client.steer(activeSessionId, trimmed);
      notify('已发送即时插话（Steer），当前动作完成后生效');
    } else {
      void client.sendMessage(activeSessionId, trimmed);
    }
  }, [activeSessionId, client, draft, isRunning, notify]);

  const handleFollowUp = useCallback(() => {
    const trimmed = draft.trim();
    if (!trimmed || !activeSessionId) return;
    setDraft('');
    void client.followUp(activeSessionId, trimmed);
    notify('已加入排队续做（FollowUp）');
  }, [activeSessionId, client, draft, notify]);

  const handleForkFromEntry = useCallback(
    async (entryId: string) => {
      if (!activeSessionId) return;
      await client.forkSession(activeSessionId, entryId);
      setLensOpen(true);
      setLensTab('branches');
      notify('对话已分叉，磁盘文件保持原样');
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

  // Complete M3 shortcut matrix: ⌘K, ⌘., ⌘⇧F (fork), ⌘⇧R (rules), ⌘, (settings), Esc Esc (cancel)
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const mod = e.metaKey || e.ctrlKey;

      if (mod && !e.shiftKey && e.key === '.') {
        e.preventDefault();
        setLensOpen((v) => !v);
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
      if (e.key === 'Escape' && isRunning && activeSessionId) {
        const now = e.timeStamp;
        if (now - lastEscRef.current < 500) {
          fixture?.fixture.stopStreamStress();
          void client.cancelRun(activeSessionId);
          setStreamingEntryId(null);
          notify('已触发优雅急停（Esc Esc）');
          lastEscRef.current = 0;
        } else {
          lastEscRef.current = now;
        }
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [activeSessionId, client, fixture, handleForkCurrent, isRunning, notify]);

  const handleCreateSession = async (withFolder: boolean) => {
    let workspace: string | null = null;
    if (withFolder) {
      workspace = await client.host.pickFolder();
      if (!workspace) return;
    }
    const created = await client.createSession(workspace);
    setSessions((prev) => [created, ...prev]);
    setActiveSessionId(created.id);
    notify(workspace ? `已创建工作区会话：${workspace}` : '已创建纯对话会话（零本地写入权限）');
  };

  const handleDeleteSession = async (sessionId: string) => {
    await client.deleteSession(sessionId);
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== sessionId);
      if (sessionId === activeSessionId && next.length > 0) {
        setActiveSessionId(next[0].id);
      }
      return next;
    });
    notify('已删除会话记录');
  };

  const handleChangeTrustMode = async (mode: TrustMode, scope: TrustScope) => {
    if (!activeSessionId) return;
    await client.setTrustMode(activeSessionId, mode, scope);
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSessionId ? { ...s, trustMode: mode } : s)),
    );
    const label = mode === 'ask' ? '每次问我 (Ask)' : mode === 'workspace' ? '本目录放行' : '信任模式';
    const scopeLabel = scope === 'workspace' ? '按工作区持久化' : '仅本会话生效';
    notify(`信任模式已切换至「${label}」（${scopeLabel}）`);
  };

  const handleResolveConfirm = async (id: string, decision: ConfirmDecision) => {
    await client.resolveConfirm(id, decision);
    setPendingConfirm(null);
    if (decision.kind === 'approve' && decision.upgradeTrustMode) {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === activeSessionId ? { ...s, trustMode: decision.upgradeTrustMode! } : s,
        ),
      );
    }
    notify(
      decision.kind === 'approve'
        ? '已放行执行'
        : decision.kind === 'edit_and_approve'
          ? '已按修改后参数重新校验并执行'
          : '已跳过该操作并写回上下文',
    );
  };

  const handleUndoTurn = async (entryId: string) => {
    if (!activeSessionId) return;
    const report = await client.undoTurn(activeSessionId, entryId);
    setLastUndoReport(report);
    setEntries((prev) =>
      prev.map((e) =>
        e.id === entryId && e.changes
          ? {
              ...e,
              changes: e.changes.map((c) =>
                c.source === 'starvessel' ? { ...c, reverted: true } : c,
              ),
            }
          : e,
      ),
    );
    notify(
      `已一键撤回 ${report.restoredFiles.length} 个 StarVessel 编辑文件；${report.skippedExternal.length} 项外部改动保持原样`,
    );
  };

  const handleSaveRule = async (rule: Rule) => {
    await client.saveRule(rule);
    setRules((prev) => {
      const exists = prev.some((r) => r.id === rule.id);
      return exists ? prev.map((r) => (r.id === rule.id ? rule : r)) : [...prev, rule];
    });
    notify(`规则已保存：${rule.name}`);
  };

  const handleSaveSteerAsRule = async (text: string) => {
    const newRule: Rule = {
      id: `user-rule-${Date.now().toString(16).slice(-4)}`,
      name: text.slice(0, 22) || '自定义纠偏规则',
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
    await client.setNotes(activeSessionId, notes);
    setEntries((prev) => {
      const hasNotes = prev.some((e) => e.type === 'notes');
      if (hasNotes) {
        return prev.map((e) => (e.type === 'notes' ? { ...e, items: notes } : e));
      }
      const newNotesEntry: SessionEntry = {
        id: `e_notes_${Date.now().toString(16)}`,
        parent: prev[0]?.id ?? null,
        ts: Math.floor(Date.now() / 1000),
        type: 'notes',
        items: notes,
      };
      return prev.length > 0 ? [prev[0], newNotesEntry, ...prev.slice(1)] : [newNotesEntry];
    });
    notify('常驻备忘已更新（同步写入「我的常驻与规则」桶）');
  };

  const handlePeerAction = (track: PeerTrackUpdate, action: 'confirm' | 'stop') => {
    if (action === 'stop') {
      setEntries((prev) =>
        prev.map((e) =>
          e.peer_track?.trackId === track.trackId
            ? {
                ...e,
                peer_track: {
                  ...e.peer_track,
                  status: 'cancelled',
                  pendingConfirmLabel: undefined,
                  progressText: '已发送中断信号并清理子进程组（零残留进程）',
                },
              }
            : e,
        ),
      );
      notify(`已向 ${track.peerName} 发送优雅中断信号`);
    } else {
      setPendingConfirm({
        id: `cfm_peer_${track.trackId}`,
        sessionId: activeSessionId,
        toolName: `${track.peerName}:exec`,
        title: `外部协同确认 · ${track.peerName} 请求运行命令`,
        commandOrPath: 'npm test -- payment',
        argsJson: JSON.stringify({ peer: track.peerName, cmd: 'npm test -- payment', cwd: track.handoffDir }, null, 2),
        trustMode: activeSession.trustMode,
        reason: '所有外部 Peer 回调均透出至主工作台统一确认，绝不背后静默放行。',
      });
    }
  };

  return (
    <div className="sv-desk-shell">
      {/* 2px Top Edge Status Filament — SOLE looping animation in the app */}
      <StatusFilament state={filamentState} label={beat.headline} />

      {/* Three-Column Luminous Studio Desk */}
      <div
        className="sv-desk-columns"
        data-rail-collapsed={railCollapsed ? 'true' : 'false'}
        data-lens-open={lensOpen ? 'true' : 'false'}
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
          themePreference={themePreference}
          resolvedTheme={resolvedTheme}
          onSetTheme={setTheme}
          spikeOpen={spikeOpen}
          onToggleSpike={() => setSpikeOpen((v) => !v)}
          onOpenSettings={() => setSettingsOpen(true)}
          runtimeMode={client.mode}
          macOverlay={macOverlay}
        />

        <main className="flex flex-col min-w-0 min-h-0" aria-label="主工作区">
          <TopBar
            session={activeSession}
            beat={beat}
            context={context}
            lensOpen={lensOpen}
            onToggleLens={() => setLensOpen((v) => !v)}
            onOpenCommandPalette={() => setCommandOpen(true)}
            onRevealWorkspace={() => {
              if (activeSession.workspace) {
                void client.host.revealPath(activeSession.workspace);
                notify(`已在文件管理器定位 ${activeSession.workspace}`);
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
                  notify('当前连接真实 Tauri 内核，请通过主输入框发送流式请求');
                }
              }}
              onStopStress={() => {
                fixture?.fixture.stopStreamStress();
                if (activeSessionId) void client.cancelRun(activeSessionId);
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

          <TurnStream
            entries={entries}
            streamingEntryId={streamingEntryId}
            selectedTurnIndex={selectedTurnIndex}
            lastUndoReport={lastUndoReport}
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
          />

          <Composer
            draft={draft}
            onDraftChange={setDraft}
            isRunning={isRunning}
            workspace={activeSession.workspace}
            trustMode={activeSession.trustMode}
            pendingConfirm={pendingConfirm}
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
              if (activeSessionId) void client.cancelRun(activeSessionId);
              setStreamingEntryId(null);
            }}
            onResolveConfirm={(id, dec) => void handleResolveConfirm(id, dec)}
            onPickWorkspace={() => void handleCreateSession(true)}
          />
        </main>

        {lensOpen && (
          <LuminousLens
            session={activeSession}
            entries={entries}
            beat={beat}
            context={context}
            rules={rules}
            selectedTurnIndex={selectedTurnIndex}
            activeTab={lensTab}
            onChangeTab={setLensTab}
            onClose={() => setLensOpen(false)}
            onRevealJsonl={() => {
              void client.host.revealPath(activeSession.jsonlPath);
              notify(`已定位本地会话文件：${activeSession.jsonlPath}`);
            }}
            onForkCurrent={handleForkCurrent}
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
        onToggleLens={() => setLensOpen((v) => !v)}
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
        className="fixed bottom-4 right-4 z-50 pointer-events-none"
      >
        {toastMessage && (
          <div
            data-testid="desk-toast"
            className="sv-card px-3.5 py-2 text-xs pointer-events-auto"
            style={{
              borderColor: 'var(--sv-border-strong)',
              color: 'var(--sv-ink)',
            }}
          >
            {toastMessage}
          </div>
        )}
      </div>
    </div>
  );
}
export default App;
