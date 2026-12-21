import type { ContextSnapshot, SessionSummary } from '../core/client';
import { modelLabel } from '../core/client';
import { useT } from '../i18n';
import { formatTokensCompact, splitContextWindow } from './context-ruler';

export interface TopBarProps {
  session: SessionSummary;
  context: ContextSnapshot;
  portholeOpen: boolean;
  hasPendingConfirm: boolean;
  onTogglePorthole: () => void;
  onOpenCommandPalette: () => void;
  onRevealWorkspace: () => void;
  onPickWorkspace: () => void;
}

/**
 * Single 48px hairline header: session title, workspace binding, model,
 * collapsed Porthole pill (micro context bar + ⌘.), and ⌘K.
 */
export function TopBar({
  session,
  context,
  portholeOpen,
  hasPendingConfirm,
  onTogglePorthole,
  onOpenCommandPalette,
  onRevealWorkspace,
  onPickWorkspace,
}: TopBarProps) {
  const t = useT().topBar;
  const workspaceDirName = session.workspace
    ? session.workspace.split(/[\\/]/).filter(Boolean).pop() ?? session.workspace
    : null;
  const shares = splitContextWindow(context);

  return (
    <header
      className="h-12 shrink-0 px-7 border-b flex items-center justify-between gap-4 overflow-hidden"
      style={{ borderColor: 'var(--sv-border)' }}
      data-tauri-drag-region
    >
      <div className="flex items-baseline gap-3 min-w-0">
        <h1 className="m-0 text-[14px] truncate whitespace-nowrap" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
          {session.title}
        </h1>

        {session.workspace ? (
          <button
            type="button"
            onClick={onRevealWorkspace}
            className="sv-link sv-mono hidden sm:inline text-xs truncate max-w-[200px]"
            title={t.revealWorkspace(session.workspace)}
          >
            {workspaceDirName}
          </button>
        ) : (
          <button
            type="button"
            onClick={onPickWorkspace}
            className="sv-link text-xs whitespace-nowrap"
            title={t.bindHint}
          >
            {t.bind}
          </button>
        )}
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {session.id && !portholeOpen && (
          <span title={modelLabel(session)} className="sv-mono text-xs truncate max-w-[240px] pr-1" style={{ color: 'var(--sv-ink-subtle)' }}>
            {modelLabel(session)}
          </span>
        )}

        <button
          type="button"
          data-testid="toggle-porthole"
          data-open={portholeOpen ? 'true' : 'false'}
          data-wait={hasPendingConfirm ? 'true' : 'false'}
          aria-expanded={portholeOpen}
          aria-label={portholeOpen ? t.closePorthole : t.openPorthole}
          title={portholeOpen ? t.closePorthole : t.openPorthole}
          onClick={onTogglePorthole}
          className="sv-porthole-pill"
        >
          {hasPendingConfirm && <span className="sv-mark" data-kind="wait" aria-hidden="true" />}
          <span>{t.porthole}</span>
          <span className="sv-micro-tape" aria-hidden="true">
            {shares.cachedLimitPct > 0 && (
              <span className="sv-hatch" style={{ inlineSize: `${shares.cachedLimitPct}%` }} />
            )}
            {shares.freshLimitPct > 0 && (
              <span data-kind="new" style={{ inlineSize: `${shares.freshLimitPct}%` }} />
            )}
          </span>
          {context.totalTokens > 0 && (
            <span className="sv-num text-[11.5px]" style={{ color: 'var(--sv-ink)' }}>
              {formatTokensCompact(context.totalTokens)}
            </span>
          )}
          <span className="sv-num text-[11px] hidden md:inline" style={{ color: 'var(--sv-ink-subtle)' }}>
            ⌘.
          </span>
        </button>

        <button
          type="button"
          data-testid="open-command-palette"
          className="sv-btn sv-mono h-[28px] min-h-[28px] px-2 text-[11.5px]"
          style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-muted)' }}
          onClick={onOpenCommandPalette}
          aria-label={t.openPalette}
          title={t.palette}
        >
          ⌘K
        </button>
      </div>
    </header>
  );
}
