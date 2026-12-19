import { useEffect, useRef, useState, type CompositionEvent, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlertCircle,
  CornerDownLeft,
  FolderOpen,
  HelpCircle,
  KeyRound,
  Pencil,
  Pin,
  RefreshCw,
  ShieldAlert,
  Square,
  X,
} from 'lucide-react';
import type { ConfirmDecision, ConfirmRequest, TrustMode } from '../core/client';
import type { DeskError } from '../core/stream-reducer';
import type { ImeTelemetryEvent } from '../hooks/useImeTextarea';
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
 * - When `isComposing` is true and a `ConfirmRequest` is active, the confirmation card
 *   automatically downgrades to a non-focus-stealing 40px warm amber bar above the textarea.
 * - Keyboard shortcut reference lives inside a declarative `popover="hint"` toggletip (`?`).
 * - `排队` (FollowUp) appears only while a run is active so idle state stays quiet and airy.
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
      reason: skipReason.trim() || '先跳过这一步',
    });
    if (ok) {
      setSkipping(false);
      setSkipReason('');
    }
  };

  const placeholderText = isRunning
    ? '运行中按 Enter 即时插话，⌘Enter 排队续做…'
    : hasMessages
      ? '继续追问，或按 Enter 在运行中插话…'
      : '输入想法，或拖入文件…';

  return (
    <div
      className="shrink-0 px-6 pb-4 pt-2"
      style={{ backgroundColor: 'var(--sv-bg)' }}
    >
      <div className="max-w-[780px] mx-auto space-y-2.5">
        {/* Actionable Chinese Error Banner (HostMismatch, missing API key, daemon offline, etc.) */}
        {deskError && (
          <div
            data-testid="desk-error-banner"
            role="alert"
            className="px-3.5 py-2.5 rounded-[6px] border text-xs flex flex-wrap items-center justify-between gap-2"
            style={{
              backgroundColor: 'var(--sv-danger-wash)',
              borderColor: 'var(--sv-danger)',
              color: 'var(--sv-ink)',
            }}
          >
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertCircle
                size={14}
                aria-hidden="true"
                className="shrink-0 mt-0.5"
                style={{ color: 'var(--sv-danger)' }}
              />
              <div className="min-w-0 space-y-0.5">
                <div style={{ color: 'var(--sv-danger)', fontWeight: 600 }}>{deskError.message}</div>
                {deskError.detail && deskError.detail !== deskError.message && (
                  <div className="sv-mono text-[11px] truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                    {deskError.detail}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {(deskError.kind === 'host_mismatch' || deskError.kind === 'keychain') && onOpenSettings && (
                <button
                  type="button"
                  data-testid="error-open-settings-btn"
                  className="sv-btn sv-btn-amber text-xs"
                  onClick={() => {
                    onDismissError?.();
                    onOpenSettings();
                  }}
                >
                  <KeyRound size={12} aria-hidden="true" />
                  {deskError.kind === 'host_mismatch' ? '重新授权 Host' : '前往配置密钥'}
                </button>
              )}
              {deskError.kind === 'offline' && onRetryRefresh && (
                <button
                  type="button"
                  className="sv-btn text-xs"
                  onClick={() => {
                    onDismissError?.();
                    onRetryRefresh();
                  }}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  重试连接
                </button>
              )}
              {onDismissError && (
                <button
                  type="button"
                  className="sv-btn sv-btn-ghost"
                  aria-label="关闭错误提示"
                  onClick={onDismissError}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Pending Confirmation: downgrades to 40px warm amber bar during IME composition WITHOUT stealing focus */}
        {pendingConfirm && isComposing && (
          <div
            data-testid="ime-confirm-bar-40px"
            role="status"
            aria-live="polite"
            className="sv-card-amber flex items-center justify-between gap-3 px-3"
            style={{
              blockSize: '40px',
              minBlockSize: '40px',
              overflow: 'hidden',
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="inline-block w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--sv-amber)' }}
                aria-hidden="true"
              />
              <span className="text-xs truncate" style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}>
                组字中 · 待确认：{pendingConfirm.commandOrPath}
              </span>
              {compositionBuffer && (
                <span className="sv-mono text-xs truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                  [{compositionBuffer}]
                </span>
              )}
            </div>
            <span className="text-xs shrink-0" style={{ color: 'var(--sv-ink-muted)' }}>
              上屏后处理 · 不抢焦点
            </span>
          </div>
        )}

        {/* Full Warm Amber Confirmation Card when NOT composing */}
        {pendingConfirm && !isComposing && (
          <section
            data-testid="confirm-card-full"
            aria-label="操作确认"
            className="sv-card-amber px-3.5 py-3 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="inline-block w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: 'var(--sv-amber)' }}
                  aria-hidden="true"
                />
                <span className="text-[0.8125rem]" style={{ color: 'var(--sv-amber-ink)', fontWeight: 600 }}>
                  {pendingConfirm.title}
                </span>
                {pendingConfirm.isConfigWrite && (
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] rounded-[4px]"
                    style={{
                      backgroundColor: 'var(--sv-card)',
                      color: 'var(--sv-amber-ink)',
                      border: '1px solid var(--sv-amber-border)',
                    }}
                  >
                    <ShieldAlert size={12} aria-hidden="true" />
                    配置写保护
                  </span>
                )}
              </div>
              <span className="sv-mono text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
                {pendingConfirm.toolName}
              </span>
            </div>

            <div
              className="px-2.5 py-1.5 rounded-[4px] sv-mono text-xs overflow-x-auto"
              style={{
                backgroundColor: 'var(--sv-card)',
                border: '1px solid var(--sv-amber-border)',
                color: 'var(--sv-ink)',
              }}
            >
              {pendingConfirm.commandOrPath}
            </div>

            <p className="m-0 text-xs" style={{ color: 'var(--sv-ink-muted)' }}>
              {pendingConfirm.reason}
            </p>

            {confirmError && (
              <p
                data-testid="confirm-error-alert"
                role="alert"
                className="m-0 px-2.5 py-1.5 rounded-[4px] text-xs"
                style={{
                  backgroundColor: 'var(--sv-danger-wash)',
                  border: '1px solid var(--sv-danger)',
                  color: 'var(--sv-danger)',
                }}
              >
                {confirmError}
              </p>
            )}

            {editingArgs && (
              <div className="space-y-1.5">
                <label
                  htmlFor="sv-edit-args"
                  className="block text-xs"
                  style={{ color: 'var(--sv-ink-muted)', fontWeight: 600 }}
                >
                  修改参数（确认后重新经 PathFacts 与规则二次核验）：
                </label>
                <textarea
                  id="sv-edit-args"
                  data-testid="confirm-edit-args-textarea"
                  rows={3}
                  value={editedArgsJson}
                  onChange={(e) => setEditedArgsJson(e.target.value)}
                  className="w-full p-2 rounded-[4px] sv-mono text-xs"
                  style={{
                    backgroundColor: 'var(--sv-card)',
                    border: '1px solid var(--sv-border-strong)',
                    color: 'var(--sv-ink)',
                  }}
                />
                <div className="flex items-center justify-end gap-2">
                  <button type="button" className="sv-btn" onClick={() => setEditingArgs(false)}>
                    取消修改
                  </button>
                  <button
                    type="button"
                    data-testid="confirm-edit-submit-btn"
                    className="sv-btn sv-btn-amber"
                    onClick={() => void submitEditedArgs()}
                  >
                    重验并执行
                  </button>
                </div>
              </div>
            )}

            {skipping && (
              <div className="flex items-center gap-2">
                <label htmlFor="sv-skip-reason" className="sv-sr-only">
                  跳过原因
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
                  placeholder="说明原因（将写回上下文让模型调整方案）"
                  className="flex-1 px-2.5 py-1.5 rounded-[8px] text-xs"
                  style={{
                    backgroundColor: 'var(--sv-card)',
                    border: '1px solid var(--sv-border-strong)',
                    color: 'var(--sv-ink)',
                  }}
                />
                <button type="button" className="sv-btn" onClick={() => void submitSkip()}>
                  确认跳过
                </button>
                <button
                  type="button"
                  className="sv-btn sv-btn-ghost"
                  aria-label="取消跳过"
                  onClick={() => setSkipping(false)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            )}

            {!editingArgs && !skipping && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  {canEditArgs && (
                    <button
                      type="button"
                      data-testid="confirm-edit-args-btn"
                      className="sv-btn"
                      onClick={openArgsEditor}
                    >
                      <Pencil size={13} aria-hidden="true" />
                      改一下再执行
                    </button>
                  )}
                  <button type="button" className="sv-btn" onClick={() => setSkipping(true)}>
                    跳过并说明原因
                  </button>
                  {pendingConfirm.canUpgradeToWorkspace && trustMode === 'ask' && (
                    <button
                      type="button"
                      className="sv-btn"
                      onClick={() =>
                        void onResolveConfirm(pendingConfirm.id, {
                          kind: 'approve',
                          upgradeTrustMode: 'workspace',
                        })
                      }
                    >
                      信任此目录并切至「本目录放行」
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="confirm-approve-btn"
                  className="sv-btn sv-btn-amber"
                  onClick={() => void onResolveConfirm(pendingConfirm.id, { kind: 'approve' })}
                >
                  执行
                  <CornerDownLeft size={13} aria-hidden="true" />
                </button>
              </div>
            )}
          </section>
        )}

        {/* Sharp 4px Architectural Native <textarea> Input Card (NEVER contenteditable) */}
        <form
          onSubmit={handleFormSubmit}
          className="rounded-[4px] px-3.5 pt-3 pb-2.5 transition-colors"
          style={{
            backgroundColor: 'var(--sv-card)',
            border: `1px solid ${isComposing ? 'var(--sv-amber)' : 'var(--sv-border-strong)'}`,
          }}
        >
          <label htmlFor="sv-composer-input" className="sv-sr-only">
            向星舟发送指令、运行中插话或排队续做
          </label>
          <div className="sv-composer-field" data-replicated-value={draft}>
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

          <div
            className="mt-2 pt-2 border-t flex items-center justify-between gap-2"
            style={{ borderColor: 'var(--sv-border)' }}
          >
            <div className="flex items-center gap-1 text-xs min-w-0">
              {isComposing ? (
                <span
                  data-testid="ime-status-pill"
                  className="px-2 py-0.5 rounded-full sv-mono text-[11px]"
                  style={{
                    backgroundColor: 'var(--sv-amber-wash)',
                    color: 'var(--sv-amber-ink)',
                    border: '1px solid var(--sv-amber-border)',
                  }}
                >
                  IME 组字中 · Enter 保护
                </span>
              ) : (
                <>
                  {!workspace && (
                    <button
                      type="button"
                      className="sv-btn sv-btn-ghost text-xs px-2"
                      onClick={onPickWorkspace}
                    >
                      <FolderOpen size={13} aria-hidden="true" />
                      绑定目录
                    </button>
                  )}
                  {onOpenNotes && (
                    <>
                      <button
                        type="button"
                        data-testid="composer-notes-btn"
                        aria-describedby="sv-remember-composer-tip"
                        className="sv-remember-composer-trigger sv-btn sv-btn-ghost text-xs px-2"
                        {...rememberTip.triggerProps}
                        onClick={() => {
                          rememberTip.closeNow();
                          onOpenNotes();
                        }}
                      >
                        <Pin size={12} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
                        <span>
                          让 AI 记住
                          {notesCount > 0 && (
                            <span className="sv-mono sv-tabular ml-1" style={{ color: 'var(--sv-ink-subtle)' }}>
                              ({notesCount})
                            </span>
                          )}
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
                    aria-label="快捷键与输入说明"
                    aria-expanded={helpOpen}
                    title="快捷键说明"
                    className="sv-help-trigger sv-btn sv-btn-ghost sv-btn-icon"
                  >
                    <HelpCircle size={14} aria-hidden="true" />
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
                    <span className="sv-mono">Enter</span> 发送 / 运行中插话 ·{' '}
                    <span className="sv-mono">⌘Enter</span> 排队续做 ·{' '}
                    <span className="sv-mono">Shift+Enter</span> 换行 ·{' '}
                    <span className="sv-mono">Esc Esc</span> 急停
                  </div>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isRunning && (
                <>
                  <button
                    type="button"
                    className="sv-btn text-xs"
                    onClick={onCancelRun}
                    title="优雅急停 (Esc Esc)"
                  >
                    <Square size={11} aria-hidden="true" />
                    停止
                  </button>
                  <button
                    type="button"
                    data-testid="composer-followup-btn"
                    className="sv-btn text-xs"
                    disabled={disabled || !draft.trim()}
                    onClick={onFollowUp}
                    title="等待本轮结束后自动续做 (⌘Enter)"
                  >
                    排队
                  </button>
                </>
              )}
              <button
                type="submit"
                data-testid="composer-submit"
                className={`sv-btn text-xs px-3.5 ${isRunning ? 'sv-btn-amber' : 'sv-btn-ink'}`}
                disabled={disabled || !draft.trim()}
              >
                {isRunning ? '插话' : '发送'}
                <CornerDownLeft size={12} aria-hidden="true" />
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
