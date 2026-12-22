/**
 * CoreClient — the SOLE boundary between React UI (`apps/ui/src`) and the desktop host.
 *
 * HARD CI INVARIANT:
 * - No file under `apps/ui/src/` except `apps/ui/src/core/tauri-bridge.ts` may import `@tauri-apps/*`.
 * - `host.keychain` NEVER exposes `get()`. Stored keys must never be returned to WebView JS.
 */
import { getT } from '../i18n';
import type {
  ConfirmDecision,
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
  TrustScope,
  UndoReport,
} from './bindings';

export function modelLabel(session: SessionSummary): string {
  return session.provider ? `${session.provider} / ${session.model}` : session.model;
}

export type {
  Command,
  ConfirmDecision,
  ConfirmRequest,
  ContextBucketItem,
  ContextBucketKey,
  ContextDeltaItem,
  ContextSnapshot,
  DaemonCommand,
  EntryContext,
  FileChangeItem,
  FileChangeSource,
  HelloHandshake,
  HookApplied,
  HookKind,
  KeychainStatus,
  LoopBeat,
  LoopBeatKind,
  LoopStage,
  ModelOptions,
  ModelProvider,
  ModelTarget,
  OpaqueThought,
  PathFacts,
  PeerDriver,
  PeerEvent,
  PeerInfo,
  PeerTrackStatus,
  PeerTrackUpdate,
  PeerUsage,
  ProviderWire,
  Rule,
  RuleActionKind,
  RuleOnNonZero,
  RuleScope,
  RuleSlot,
  SearchHit,
  ServerEvent,
  SessionEntry,
  SessionEntryType,
  SessionSummary,
  StreamDelta,
  ThoughtBlock,
  TokenUsage,
  ToolCallItem,
  TrustMode,
  TrustScope,
  UndoReport,
} from './bindings';

export interface CoreClient {
  readonly mode: 'tauri' | 'fixture';

  /** Called when the local daemon is lost. Nothing works until `reconnect()`. */
  onDisconnect(handler: () => void): () => void;
  /** Starts a new daemon if the last one is gone. Later calls wait for it. */
  reconnect(): Promise<void>;

  listSessions(): Promise<SessionSummary[]>;
  createSession(workspace: string | null): Promise<SessionSummary>;
  openSession(sessionId: string): Promise<SessionEntry[]>;
  forkSession(sessionId: string, fromEntryId: string): Promise<SessionEntry>;
  undoTurn(sessionId: string, turnEntryId: string): Promise<UndoReport>;
  searchSessions(query: string): Promise<SearchHit[]>;
  deleteSession(sessionId: string): Promise<void>;

  listModelOptions(): Promise<ModelOptions>;
  setSessionModel(sessionId: string, target: ModelTarget | null): Promise<ModelTarget>;
  sendMessage(sessionId: string, text: string, attachments?: string[], expected?: ModelTarget): Promise<void>;
  steer(sessionId: string, text: string): Promise<void>;
  followUp(sessionId: string, text: string): Promise<void>;
  setNotes(sessionId: string, notes: string[]): Promise<void>;
  cancelRun(sessionId: string): Promise<void>;
  resolveConfirm(id: string, decision: ConfirmDecision): Promise<void>;
  setTrustMode(sessionId: string, mode: TrustMode, scope: TrustScope): Promise<void>;
  subscribe(
    sessionId: string,
    afterEntryId: string | null,
    onEvent: (ev: ServerEvent) => void,
  ): Promise<() => void>;

  listRules(): Promise<Rule[]>;
  saveRule(rule: Rule): Promise<void>;
  listPeers(): Promise<PeerInfo[]>;
  delegatePeer(sessionId: string, peerId: string, task: string): Promise<void>;

  host: {
    pickFolder(): Promise<string | null>;
    openExternal(httpOrHttpsUrl: string): Promise<void>;
    revealPath(path: string): Promise<void>;
    assetUrl(localPath: string): string;
    keychain: {
      status(provider: string): Promise<KeychainStatus>;
      set(provider: string, apiKey: string, allowedHost: string): Promise<void>;
      delete(provider: string): Promise<void>;
    };
  };
}

/** Validate external URLs strictly against http:/https: before leaving WebView. */
export function assertSafeExternalUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(getT().errors.unsafeExternalUrl(parsed.protocol));
  }
  return parsed.toString();
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

/** True when running inside macOS Tauri v2 with `titleBarStyle: "Overlay"`. */
export function isMacDesktopOverlay(): boolean {
  if (!isTauriRuntime() || typeof navigator === 'undefined') return false;
  return /Mac/i.test(navigator.platform || navigator.userAgent);
}
