import { useEffect, useRef, useState, type CompositionEvent, type FormEvent, type KeyboardEvent } from 'react';
import { CornerDownLeft, FolderOpen, Pin, X } from 'lucide-react';
import type { ConfirmDecision, ConfirmRequest, TrustMode } from '../core/client';
import type { DeskError } from '../core/stream-reducer';
import type { ImeTelemetryEvent } from '../hooks/useImeTextarea';
import { useT } from '../i18n';
import { RememberPrinciplePopover, useRememberTipController } from './RememberPrinciplePopover';

export interface ComposerProps {
  draft: string;
  onDraftChange: (value: string) => void;
  isRunning: boolean;
  hasMessages?: boolean;
  notesCount?: number;
  disabled?: boolean;
  workspace: string | null;
  trustMode: TrustMode;
  pendingConfirm: ConfirmRequest | null;
  confirmError?: string | null;
  deskError?: DeskError | null;
  isComposing: boolean;
  compositionBuffer: string;
  lastTelemetry?: ImeTelemetryEvent;
  onCompositionStart: (e: CompositionEvent<HTMLTextAreaElement>) => void;
  onCompositionUpdate: (e: CompositionEvent<HTMLTextAreaElement>) => void;
  onCompositionEnd: (e: CompositionEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onSubmit: () => void;
  onFollowUp: () => void;
  onCancelRun: () => void;
  onResolveConfirm: (id: string, decision: ConfirmDecision) => Promise<boolean>;
  onDismissError?: () => void;
  onOpenSettings?: () => void;
  onRetryRefresh?: () => void;
  onPickWorkspace: () => void;
  onOpenNotes?: () => void;
}

/**
 * Native <textarea> composer (NEVER contenteditable) with CJK IME-safe confirmation bar downgrade.
 *
 * The confirmation and the input share one "decision zone" under a 1.5px ink edge:
 * - When `isComposing` is true and a `ConfirmRequest` is active, the confirmation
 *   shrinks to a non-focus-stealing 40px line above the textarea.
 * - The shortcut hint is the trigger of a declarative `popover="hint"` toggletip.
 * - `排队` (FollowUp) appears only while a run is active so the idle state stays quiet.
 */
export function Composer({
  draft,
  onDraftChange,
  isRunning,
  hasMessages = true,
  notesCount = 0,
  disabled = false,
  workspace,
  trustMode,
  pendingConfirm,
  confirmError = null,
  deskError = null,
  isComposing,
  compositionBuffer,
  onCompositionStart,
  onCompositionUpdate,
  onCompositionEnd,
  onKeyDown,
  onSubmit,
  onFollowUp,
  onCancelRun,
  onResolveConfirm,
  onDismissError,
  onOpenSettings,
  onRetryRefresh,
  onPickWorkspace,
  onOpenNotes,
}: ComposerProps) {
  const t = useT().composer;
  const [editingArgs, setEditingArgs] = useState(false);
  const [editedArgsJson, setEditedArgsJson] = useState('');
  const [skipping, setSkipping] = useState(false);
  const [skipReason, setSkipReason] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const helpPopoverRef = useRef<HTMLDivElement | null>(null);
  const rememberTip = useRememberTipController({ openOnClick: false });

  // Sync aria-expanded for `?` shortcut toggletip
  useEffect(() => {
    const el = helpPopoverRef.current;
    if (!el) return;
    const onToggle = (ev: Event) => {
      const te = ev as ToggleEvent;
      setHelpOpen(te.newState === 'open');
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, []);

  // Reset inline confirm forms when active confirmation request changes
  useEffect(() => {
    setEditingArgs(false);
    setSkipping(false);
    setSkipReason('');
  }, [pendingConfirm?.id]);

  // Match `crates/sv-daemon/src/executor.rs`: rule & peer confirms disallow EditAndApprove
  const canEditArgs =
    pendingConfirm !== null &&
    pendingConfirm.toolName !== 'rule' &&
    !pendingConfirm.toolName.includes(':');

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!disabled) onSubmit();
  };

  const openArgsEditor = () => {
    if (!pendingConfirm || !canEditArgs) return;
    setEditedArgsJson(pendingConfirm.argsJson);
    setEditingArgs(true);
    setSkipping(false);
  };

  const submitEditedArgs = async () => {
    if (!pendingConfirm) return;
    const ok = await onResolveConfirm(pendingConfirm.id, {
      kind: 'edit_and_approve',
      editedArgsJson: editedArgsJson || pendingConfirm.argsJson,
    });
    if (ok) {
      setEditingArgs(false);
    }
  };

  const submitSkip = async () => {
    if (!pendingConfirm) return;
    const ok = await onResolveConfirm(pendingConfirm.id, {
      kind: 'skip',
      reason: skipReason.trim() || t.skipDefaultReason,
    });
    if (ok) {
      setSkipping(false);
      setSkipReason('');
    }
  };

  const placeholderText = isRunning
    ? t.placeholderRunning
    : hasMessages
      ? t.placeholderContinue
      : t.placeholderNew;

  const submitDisabled = disabled || !draft.trim();

  return (
    <div className="shrink-0 px-8 pb-[18px]">
      <div className="sv-zone max-w-[800px] mx-auto" data-composing={isComposing ? 'true' : 'false'}>
        {/* Actionable error strip (HostMismatch, missing API key, daemon offline, …) */}
        {deskError && (
          <div data-testid="desk-error-banner" role="alert" className="sv-zone-strip">
            <span className="sv-wait">
              <span className="sv-mark" data-kind="wait" aria-hidden="true" />
              {t.error}
            </span>
            <div className="min-w-0 py-2">
              <div style={{ color: 'var(--sv-ink)' }}>{deskError.message}</div>
              {deskError.detail && deskError.detail !== deskError.message && (
                <div className="sv-mono text-[11.5px] truncate" style={{ color: 'var(--sv-ink-subtle)' }}>
                  {deskError.detail}
                </div>
              )}
            </div>
            <div className="sv-zone-actions">
              {(deskError.kind === 'host_mismatch' || deskError.kind === 'keychain') && onOpenSettings && (
                <button
                  type="button"
                  data-testid="error-open-settings-btn"
                  className="sv-btn sv-btn-line"
                  onClick={() => {
                    onDismissError?.();
                    onOpenSettings();
                  }}
                >
                  {deskError.kind === 'host_mismatch' ? t.reauthorizeHost : t.goSetKey}
                </button>
              )}
              {deskError.kind === 'offline' && onRetryRefresh && (
                <button
                  type="button"
                  className="sv-btn sv-btn-line"
                  onClick={() => {
                    onDismissError?.();
                    onRetryRefresh();
                  }}
                >
                  {t.retryConnection}
                </button>
              )}
              {onDismissError && (
                <button
                  type="button"
                  className="sv-btn sv-btn-ghost sv-btn-icon"
                  aria-label={t.dismissError}
                  onClick={onDismissError}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Pending confirmation shrinks to a 40px line during IME composition WITHOUT stealing focus */}
        {pendingConfirm && isComposing && (
          <div
            data-testid="ime-confirm-bar-40px"
            role="status"
            aria-live="polite"
            className="sv-zone-strip"
            data-ime="true"
          >
            <span className="sv-wait">
              <span className="sv-mark" data-kind="wait" aria-hidden="true" />
              {t.composingWaiting}
            </span>
            <span className="sv-zone-cmd">
              <span style={{ color: 'var(--sv-ink-subtle)' }}>{pendingConfirm.toolName}</span>
              {'　'}
              {pendingConfirm.commandOrPath}
              {compositionBuffer && (
                <span style={{ color: 'var(--sv-ink-subtle)' }}>
                  {'　'}[{compositionBuffer}]
                </span>
              )}
            </span>
            <span className="text-[12.5px] shrink-0" style={{ color: 'var(--sv-ink-muted)' }}>
              {t.confirmAfterCommit}
            </span>
          </div>
        )}

        {/* Full confirmation when NOT composing: one line says what is about to happen */}
        {pendingConfirm && !isComposing && (
          <section data-testid="confirm-card-full" aria-label={t.confirmAria}>
            <div className="sv-zone-strip">
              <span className="sv-wait">
                <span className="sv-mark" data-kind="wait" aria-hidden="true" />
                {pendingConfirm.isConfigWrite ? t.configGuard : t.waiting}
              </span>
              <span className="sv-zone-cmd" title={pendingConfirm.commandOrPath}>
                <span style={{ color: 'var(--sv-ink-subtle)' }}>{pendingConfirm.toolName}</span>
                {'　'}
                {pendingConfirm.commandOrPath}
              </span>
              <div className="sv-zone-actions">
                {editingArgs ? (
                  <>
                    <button type="button" className="sv-btn sv-btn-ghost" onClick={() => setEditingArgs(false)}>
                      {t.cancelEdit}
                    </button>
                    <button
                      type="button"
                      data-testid="confirm-edit-submit-btn"
                      className="sv-btn sv-btn-ink"
                      onClick={() => void submitEditedArgs()}
                    >
                      {t.recheckAndRun}
                      <CornerDownLeft size={13} aria-hidden="true" />
                    </button>
                  </>
                ) : skipping ? (
                  <>
                    <button
                      type="button"
                      className="sv-btn sv-btn-ghost"
                      aria-label={t.cancelSkipAria}
                      onClick={() => setSkipping(false)}
                    >
                      {t.cancel}
                    </button>
                    <button type="button" className="sv-btn sv-btn-line" onClick={() => void submitSkip()}>
                      {t.confirmSkip}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="sv-btn sv-btn-ghost" onClick={() => setSkipping(true)}>
                      {t.skip}
                    </button>
                    {canEditArgs && (
                      <button
                        type="button"
                        data-testid="confirm-edit-args-btn"
                        className="sv-btn sv-btn-ghost"
                        onClick={openArgsEditor}
                      >
                        {t.editArgs}
                      </button>
                    )}
                    {pendingConfirm.canUpgradeToWorkspace && trustMode === 'ask' && (
                      <button
                        type="button"
                        className="sv-btn sv-btn-line"
                        onClick={() =>
                          void onResolveConfirm(pendingConfirm.id, {
                            kind: 'approve',
                            upgradeTrustMode: 'workspace',
                          })
                        }
                      >
                        {t.alwaysAllowHere}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="confirm-approve-btn"
                      className="sv-btn sv-btn-ink"
                      onClick={() => void onResolveConfirm(pendingConfirm.id, { kind: 'approve' })}
                    >
                      {t.run}
                      <CornerDownLeft size={13} aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </div>

            <p className="sv-zone-note">
              <span style={{ color: 'var(--sv-ink-muted)' }}>{pendingConfirm.title}</span>
              {pendingConfirm.reason ? `　${pendingConfirm.reason}` : ''}
            </p>

            {confirmError && (
              <p data-testid="confirm-error-alert" role="alert" className="sv-zone-alert">
                {confirmError}
              </p>
            )}

            {editingArgs && (
              <div className="pt-2.5">
                <label
                  htmlFor="sv-edit-args"
                  className="block pb-1.5 text-[11.5px]"
                  style={{ color: 'var(--sv-ink-muted)' }}
                >
                  {t.editArgsLabel}
                </label>
                <textarea
                  id="sv-edit-args"
                  data-testid="confirm-edit-args-textarea"
                  rows={3}
                  value={editedArgsJson}
                  onChange={(e) => setEditedArgsJson(e.target.value)}
                  className="sv-zone-args"
                />
              </div>
            )}

            {skipping && (
              <div className="pt-2 flex flex-col">
                <label htmlFor="sv-skip-reason" className="text-[11.5px]" style={{ color: 'var(--sv-ink-muted)' }}>
                  {t.skipReasonLabel}
                </label>
                <input
                  id="sv-skip-reason"
                  type="text"
                  value={skipReason}
                  onChange={(e) => setSkipReason(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                      void submitSkip();
                    }
                  }}
                  placeholder={t.skipReasonPlaceholder}
                  className="sv-input-line"
                />
              </div>
            )}
          </section>
        )}

        {/* Native <textarea> (NEVER contenteditable) */}
        <form onSubmit={handleFormSubmit}>
          <label htmlFor="sv-composer-input" className="sv-sr-only">
            {t.inputLabel}
          </label>
          <div className="sv-composer-field pt-3 pb-1" data-replicated-value={draft}>
            <textarea
              id="sv-composer-input"
              data-testid="composer-textarea"
              className="sv-composer-textarea"
              rows={2}
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              onCompositionStart={onCompositionStart}
              onCompositionUpdate={onCompositionUpdate}
              onCompositionEnd={onCompositionEnd}
              onKeyDown={onKeyDown}
              placeholder={placeholderText}
            />
          </div>

          <div className="sv-zone-foot">
            <div className="flex items-center gap-[18px] text-xs min-w-0">
              {isComposing ? (
                <span
                  data-testid="ime-status-pill"
                  className="sv-mono text-[11.5px]"
                  style={{ color: 'var(--sv-amber-ink)' }}
                >
                  {t.imeGuard}
                </span>
              ) : (
                <>
                  {!workspace && (
                    <button type="button" className="sv-link inline-flex items-center gap-1.5" onClick={onPickWorkspace}>
                      <FolderOpen size={12} aria-hidden="true" />
                      {t.bindFolder}
                    </button>
                  )}
                  {onOpenNotes && (
                    <>
                      <button
                        type="button"
                        data-testid="composer-notes-btn"
                        aria-describedby="sv-remember-composer-tip"
                        className="sv-remember-composer-trigger sv-link inline-flex items-center gap-1.5"
                        {...rememberTip.triggerProps}
                        onClick={() => {
                          rememberTip.closeNow();
                          onOpenNotes();
                        }}
                      >
                        <Pin size={12} aria-hidden="true" />
                        <span className="whitespace-nowrap">
                          {t.remember}
                          {notesCount > 0 && <span className="sv-num"> · {notesCount}</span>}
                        </span>
                      </button>
                      <RememberPrinciplePopover
                        id="sv-remember-composer-tip"
                        testId="remember-composer-popover"
                        popoverRef={rememberTip.popoverRef}
                        {...rememberTip.popoverProps}
                      />
                    </>
                  )}
                  <button
                    type="button"
                    data-testid="composer-help-btn"
                    popoverTarget="sv-composer-help"
                    aria-label={t.helpAria}
                    aria-expanded={helpOpen}
                    className="sv-help-trigger sv-link sv-mono text-[11.5px] truncate"
                    style={{ color: 'var(--sv-ink-subtle)' }}
                  >
                    {t.helpLine(isRunning)}
                  </button>
                  <div
                    ref={helpPopoverRef}
                    id="sv-composer-help"
                    data-sv-toggletip=""
                    popover="hint"
                    role="tooltip"
                    data-testid="composer-help-popover"
                    className="sv-toggletip"
                  >
                    <span className="sv-mono">Enter</span> {t.helpSend} ·{' '}
                    <span className="sv-mono">⌘Enter</span> {t.helpQueue} ·{' '}
                    <span className="sv-mono">Shift+Enter</span> {t.helpNewline} ·{' '}
                    <span className="sv-mono">Esc Esc</span> {t.helpStop}
                  </div>
                </>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isRunning && (
                <>
                  <button type="button" className="sv-btn sv-btn-ghost" onClick={onCancelRun} title={t.stopTitle}>
                    {t.stop}
                  </button>
                  <button
                    type="button"
                    data-testid="composer-followup-btn"
                    className="sv-btn sv-btn-ghost"
                    disabled={submitDisabled}
                    onClick={onFollowUp}
                    title={t.queueTitle}
                  >
                    {t.queue}
                  </button>
                </>
              )}
              <button type="submit" data-testid="composer-submit" className="sv-btn sv-btn-ink" disabled={submitDisabled}>
                {isRunning ? t.steer : t.send}
                <CornerDownLeft size={12} aria-hidden="true" />
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
