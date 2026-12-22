/**
 * Tauri v2 host bridge implementing CoreClient.
 *
 * HARD CI INVARIANT: This is the ONLY file under `apps/ui/src/` permitted to
 * import `@tauri-apps/*`. Swapping to the ~700 LOC Electron escape hatch requires
 * replacing only this file and leaving all React UI untouched.
 */
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  ConfirmDecision,
  DaemonCommand,
  KeychainStatus,
  ModelOptions,
  ModelTarget,
  PeerInfo,
  Rule,
  SearchHit,
  ServerEvent,
  SessionEntry,
  SessionSummary,
  TrustMode,
  UndoReport,
} from './bindings';
import { assertSafeExternalUrl, type CoreClient } from './client';

async function rpc<T>(command: DaemonCommand): Promise<T> {
  return invoke<T>('sv_rpc', { command });
}

export function createTauriClient(): CoreClient {
  return {
    mode: 'tauri',

    onDisconnect(handler) {
      const unlisten = listen('sv:offline', () => handler());
      return () => void unlisten.then((stop) => stop());
    },
    reconnect: () => invoke<void>('sv_reconnect'),

    listSessions: () => rpc<SessionSummary[]>({ kind: 'list_sessions' }),
    createSession: (workspace) => rpc<SessionSummary>({ kind: 'create_session', workspace }),
    openSession: (sessionId) => rpc<SessionEntry[]>({ kind: 'open_session', session_id: sessionId }),
    forkSession: (sessionId, fromEntryId) =>
      rpc<SessionEntry>({ kind: 'fork_session', session_id: sessionId, from_entry_id: fromEntryId }),
    undoTurn: (sessionId, turnEntryId) =>
      rpc<UndoReport>({ kind: 'undo_turn', session_id: sessionId, turn_entry_id: turnEntryId }),
    searchSessions: (query) => rpc<SearchHit[]>({ kind: 'search_sessions', query }),
    deleteSession: (sessionId) => rpc<void>({ kind: 'delete_session', session_id: sessionId }),

    listModelOptions: () => rpc<ModelOptions>({ kind: 'list_model_options' }),
    setSessionModel: (sessionId, target) =>
      rpc<ModelTarget>({ kind: 'set_session_model', session_id: sessionId, target }),
    sendMessage: (sessionId, text, attachments, expected) =>
      rpc<void>({ kind: 'send_message', session_id: sessionId, text, attachments, expected }),
    steer: (sessionId, text) => rpc<void>({ kind: 'steer', session_id: sessionId, text }),
    followUp: (sessionId, text) => rpc<void>({ kind: 'follow_up', session_id: sessionId, text }),
    setNotes: (sessionId, notes) => rpc<void>({ kind: 'set_notes', session_id: sessionId, notes }),
    cancelRun: (sessionId) => rpc<void>({ kind: 'cancel_run', session_id: sessionId }),
    resolveConfirm: (id, decision: ConfirmDecision) =>
      rpc<void>({ kind: 'resolve_confirm', id, decision }),
    setTrustMode: (sessionId, mode: TrustMode, scope) =>
      rpc<void>({ kind: 'set_trust_mode', session_id: sessionId, mode, scope }),

    async subscribe(sessionId, afterEntryId, onEvent) {
      const unlisten = await listen<ServerEvent>('sv:event', (event) => {
        if (event.payload && event.payload.sessionId === sessionId) {
          onEvent(event.payload);
        }
      });

      try {
        await rpc<void>({
          kind: 'subscribe',
          session_id: sessionId,
          after_entry_id: afterEntryId,
        });
      } catch (err) {
        unlisten();
        throw err;
      }

      return () => {
        unlisten();
        void rpc<void>({ kind: 'unsubscribe', session_id: sessionId }).catch(() => {
          // Best-effort cleanup when window closes or switches session
        });
      };
    },

    listRules: () => rpc<Rule[]>({ kind: 'list_rules' }),
    saveRule: (rule) => rpc<void>({ kind: 'save_rule', rule }),
    listPeers: () => rpc<PeerInfo[]>({ kind: 'list_peers' }),
    delegatePeer: (sessionId, peerId, task) =>
      rpc<void>({ kind: 'delegate_peer', session_id: sessionId, peer_id: peerId, task }),

    host: {
      pickFolder: () => invoke<string | null>('host_pick_folder'),
      openExternal: (httpOrHttpsUrl) => {
        const safeUrl = assertSafeExternalUrl(httpOrHttpsUrl);
        return invoke<void>('host_open_external', { url: safeUrl });
      },
      revealPath: (path) => invoke<void>('host_reveal_path', { path }),
      assetUrl: (localPath) => convertFileSrc(localPath, 'sv-asset'),
      keychain: {
        status: (provider) => invoke<KeychainStatus>('host_keychain_status', { provider }),
        set: (provider, apiKey, allowedHost) =>
          invoke<void>('host_keychain_set', { provider, apiKey, allowedHost }),
        delete: (provider) => invoke<void>('host_keychain_delete', { provider }),
      },
    },
  };
}
