import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  FolderOpen,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
} from 'lucide-react';
import type { SearchHit, SessionSummary, TrustMode, TrustScope } from '../core/client';
import { formatSessionTime } from '../core/stream-reducer';
import type { ResolvedTheme } from '../hooks/useTheme';
import { useT } from '../i18n';
import { StarVesselMark } from './StarVesselMark';

export interface LeftRailProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  sessions: SessionSummary[];
  activeSessionId: string;
  activeWorkspace: string | null;
  onSelectSession: (id: string) => void;
  onCreateSession: (withFolder: boolean) => void;
  onDeleteSession: (id: string) => void;
  onSearch: (query: string) => Promise<SearchHit[]>;
  activeTrustMode: TrustMode;
  trustScope: TrustScope;
  onChangeTrustScope: (scope: TrustScope) => void;
  onChangeTrustMode: (mode: TrustMode, scope: TrustScope) => void;
  resolvedTheme: ResolvedTheme;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  macOverlay?: boolean;
}

/** Trust modes in menu order; their labels live in the `leftRail.trustModes` dictionary. */
const TRUST_MODES: TrustMode[] = ['ask', 'workspace', 'trust'];

export function LeftRail({
  collapsed,
  onToggleCollapse,
  sessions,
  activeSessionId,
  activeWorkspace,
  onSelectSession,
  onCreateSession,
  onDeleteSession,
  onSearch,
  activeTrustMode,
  trustScope,
  onChangeTrustScope,
  onChangeTrustMode,
  resolvedTheme,
  onToggleTheme,
  onOpenSettings,
  macOverlay = false,
}: LeftRailProps) {
  const messages = useT();
  const t = messages.leftRail;
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [trustPopoverOpen, setTrustPopoverOpen] = useState(false);
  const trustPopoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveScope: TrustScope = activeWorkspace ? trustScope : 'session';
  const activeTrustLabel = (t.trustModes[activeTrustMode] ?? t.trustModes.ask).short;
  const themeToggleLabel = resolvedTheme === 'dark' ? t.toLightTheme : t.toDarkTheme;
  const showSearchField = sessions.length > 5 || searchOpen || query.length > 0;

  useEffect(() => {
    const el = trustPopoverRef.current;
    if (!el) return;
    const onToggle = (ev: Event) => {
      const te = ev as ToggleEvent;
      setTrustPopoverOpen(te.newState === 'open');
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, [collapsed]);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  const handleQueryChange = async (value: string) => {
    setQuery(value);
    if (!value.trim()) {
      setHits(null);
      return;
    }
    const found = await onSearch(value);
    setHits(found);
  };

  const renderThemeIcon = () =>
    resolvedTheme === 'dark' ? (
      <Sun size={14} aria-hidden="true" />
    ) : (
      <Moon size={14} aria-hidden="true" />
    );

  if (collapsed) {
    return (
      <nav
        aria-label={t.railCollapsedAria}
        className="flex flex-col items-center justify-between pb-2.5 px-1.5 border-r"
        style={{ borderColor: 'var(--sv-border)', paddingTop: macOverlay ? '38px' : '10px' }}
      >
        {macOverlay && (
          <div data-tauri-drag-region className="fixed top-0 left-0 w-[78px] h-[36px]" aria-hidden="true" />
        )}
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            className="sv-btn sv-btn-ghost sv-btn-icon"
            aria-label={t.expandRail}
            title={t.expandRail}
            onClick={onToggleCollapse}
          >
            <PanelLeftOpen size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sv-btn sv-btn-line sv-btn-icon"
            aria-label={t.newChat}
            title={t.newChat}
            onClick={() => onCreateSession(false)}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
          <div className="mt-2 flex flex-col items-center gap-1">
            {sessions.map((s) => {
              const isActive = s.id === activeSessionId;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-label={s.title}
                  title={s.title}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => onSelectSession(s.id)}
                  className="sv-btn sv-btn-ghost sv-btn-icon-md text-xs"
                  style={{
                    color: isActive ? 'var(--sv-ink)' : 'var(--sv-ink-muted)',
                    fontWeight: isActive ? 600 : 400,
                    backgroundColor: isActive ? 'var(--sv-surface)' : undefined,
                  }}
                >
                  {s.title.slice(0, 1)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col items-center gap-1">
          <button
            type="button"
            data-testid="theme-cycle-btn"
            className="sv-btn sv-btn-ghost sv-btn-icon"
            aria-label={themeToggleLabel}
            title={themeToggleLabel}
            onClick={onToggleTheme}
          >
            {renderThemeIcon()}
          </button>
          <button
            type="button"
            data-testid="open-settings-btn"
            className="sv-btn sv-btn-ghost sv-btn-icon"
            aria-label={t.openSettings}
            title={t.settings}
            onClick={onOpenSettings}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
          </button>
        </div>
      </nav>
    );
  }

  return (
    <nav
      aria-label={t.railAria}
      className="flex flex-col min-h-0 px-4 pb-3 border-r"
      style={{ borderColor: 'var(--sv-border)' }}
    >
      {/* macOS Overlay titleBarStyle traffic-light clearance (x=12..72px, y=12..28px) */}
      {macOverlay && (
        <div
          data-tauri-drag-region
          data-testid="macos-traffic-light-clearance"
          className="h-[34px] shrink-0"
          aria-hidden="true"
        />
      )}

      <div data-tauri-drag-region className="h-12 shrink-0 flex items-center justify-between gap-1">
        <div className="flex items-center gap-2 min-w-0">
          <StarVesselMark size={18} className="shrink-0" />
          <span className="text-[15px] leading-none truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
            {messages.common.productName}
          </span>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {sessions.length <= 5 && (
            <button
              type="button"
              data-testid="toggle-session-search"
              className="sv-btn sv-btn-ghost sv-btn-icon"
              style={{ color: showSearchField ? 'var(--sv-ink)' : 'var(--sv-ink-subtle)' }}
              aria-label={t.searchSessions}
              aria-expanded={showSearchField}
              title={t.searchSessions}
              onClick={() => {
                if (showSearchField) {
                  setSearchOpen(false);
                  setQuery('');
                  setHits(null);
                } else {
                  setSearchOpen(true);
                }
              }}
            >
              <Search size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="sv-btn sv-btn-ghost sv-btn-icon"
            style={{ color: 'var(--sv-ink-subtle)' }}
            aria-label={t.collapseRail}
            title={t.collapseRail}
            onClick={onToggleCollapse}
          >
            <PanelLeftClose size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="pt-1.5 pb-3 shrink-0 grid grid-cols-[minmax(0,1fr)_32px] gap-2">
        <button
          type="button"
          data-testid="new-chat-session"
          className="sv-btn sv-btn-line h-8 justify-start gap-2"
          onClick={() => onCreateSession(false)}
        >
          <Plus size={13} aria-hidden="true" />
          {t.newChat}
        </button>
        <button
          type="button"
          data-testid="new-workspace-session"
          className="sv-btn sv-btn-icon-md"
          style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-muted)' }}
          aria-label={t.openProjectFolder}
          title={t.openProjectFolder}
          onClick={() => onCreateSession(true)}
        >
          <FolderOpen size={14} aria-hidden="true" />
        </button>
      </div>

      {showSearchField && (
        <div className="sv-field-line shrink-0 mb-3 flex items-center gap-2">
          <label htmlFor="sv-session-search" className="sv-sr-only">
            {t.searchSessions}
          </label>
          <Search size={13} aria-hidden="true" className="shrink-0" style={{ color: 'var(--sv-ink-subtle)' }} />
          <input
            ref={searchInputRef}
            id="sv-session-search"
            data-testid="session-search-input"
            type="search"
            value={query}
            onChange={(e) => void handleQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQuery('');
                setHits(null);
                setSearchOpen(false);
              }
            }}
            placeholder={t.searchSessions}
            className="sv-bare-input w-full h-8 text-[13px]"
            style={{ color: 'var(--sv-ink)' }}
          />
        </div>
      )}

      {hits && <div className="sv-label shrink-0 pb-2">{t.hitCount(hits.length)}</div>}

      {/* Session list or search hits */}
      <div className="sv-scroll flex-1 min-h-0 -mr-4 pr-4 pt-1" style={{ scrollbarGutter: 'auto' }}>
        {hits ? (
          <ul className="sv-session-list m-0 p-0 list-none">
            {hits.map((hit) => (
              <li key={`${hit.sessionId}-${hit.entryId}`}>
                <button
                  type="button"
                  onClick={() => {
                    onSelectSession(hit.sessionId);
                    setQuery('');
                    setHits(null);
                    setSearchOpen(false);
                  }}
                  className="sv-session-row w-full text-left py-2.5 bg-transparent border-x-0 border-b-0 cursor-pointer"
                >
                  <span aria-hidden="true" />
                  <span className="min-w-0 flex flex-col gap-px">
                    <span className="text-[13px] truncate" style={{ fontWeight: 600, color: 'var(--sv-ink)' }}>
                      {hit.sessionTitle}
                    </span>
                    <span className="text-[11.5px] line-clamp-2" style={{ color: 'var(--sv-ink-muted)' }}>
                      {hit.snippet}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : sessions.length === 0 ? (
          <div
            className="py-2.5 text-[12.5px] border-t"
            style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
          >
            {t.noSessions}
          </div>
        ) : (
          <ul className="sv-session-list m-0 p-0 list-none">
            {sessions.map((s) => {
              const isActive = s.id === activeSessionId;
              const isConfirmingDelete = confirmDeleteId === s.id;
              const dirName = s.workspace
                ? s.workspace.split(/[\\/]/).filter(Boolean).pop() ?? s.workspace
                : null;
              const timeStr = formatSessionTime(s.updatedAt);

              return (
                <li key={s.id} className="group relative">
                  {isConfirmingDelete ? (
                    <div
                      className="sv-session-confirm py-2.5 border-t flex flex-col gap-2"
                      style={{ borderColor: 'var(--sv-border)' }}
                    >
                      <div className="text-[12.5px] truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                        {t.deleteConfirm(s.title)}
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button type="button" className="sv-btn sv-btn-ghost text-xs" onClick={() => setConfirmDeleteId(null)}>
                          {t.cancel}
                        </button>
                        <button
                          type="button"
                          data-testid={`confirm-delete-${s.id}`}
                          className="sv-btn sv-btn-line text-xs"
                          onClick={() => {
                            onDeleteSession(s.id);
                            setConfirmDeleteId(null);
                          }}
                        >
                          {t.confirmDelete}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div data-active={isActive ? 'true' : 'false'} className="sv-session-row">
                      <span className="sv-mark" data-kind="ink" style={{ visibility: isActive ? 'visible' : 'hidden' }} aria-hidden="true" />
                      <button
                        type="button"
                        onClick={() => onSelectSession(s.id)}
                        className="min-w-0 text-left py-2.5 bg-transparent border-0 cursor-pointer flex flex-col gap-px"
                        aria-current={isActive ? 'page' : undefined}
                      >
                        <span
                          className="text-[13.5px] truncate leading-snug"
                          style={{
                            color: isActive ? 'var(--sv-ink)' : 'var(--sv-ink-muted)',
                            fontWeight: isActive ? 600 : 400,
                          }}
                        >
                          {s.title}
                        </span>
                        <span className="sv-mono sv-tabular text-[11px] truncate" style={{ color: 'var(--sv-ink-subtle)' }}>
                          {dirName ?? t.chatOnly}
                          {timeStr ? ` · ${timeStr}` : ''}
                        </span>
                      </button>

                      <span className="flex items-center gap-1">
                        {sessions.length > 1 && (
                          <button
                            type="button"
                            data-testid={`delete-session-${s.id}`}
                            aria-label={t.deleteSessionAria(s.title)}
                            title={t.deleteSession}
                            onClick={() => setConfirmDeleteId(s.id)}
                            className="p-1 bg-transparent border-0 cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                            style={{ color: 'var(--sv-ink-subtle)' }}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        )}
                        {s.needsAttention && (
                          <span className="sv-mark" data-kind="wait" role="img" aria-label={t.needsAttention} title={t.needsAttention} />
                        )}
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Single-row footer: trust mode (native popover="auto" with honest boundary disclosure), theme, settings */}
      <div className="shrink-0 pt-2.5 border-t flex items-center justify-between gap-2" style={{ borderColor: 'var(--sv-border)' }}>
        <button
          type="button"
          data-testid="trust-popover-trigger"
          popoverTarget="sv-trust-popover"
          aria-expanded={trustPopoverOpen}
          className="sv-trust-trigger sv-link inline-flex items-center gap-1.5 h-7 min-w-0 text-[12.5px]"
          title={t.trustTriggerTitle}
        >
          <span style={{ color: 'var(--sv-ink-subtle)' }}>{t.trust}</span>
          <span className="truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
            {activeTrustLabel}
          </span>
          <ChevronDown size={12} aria-hidden="true" style={{ color: 'var(--sv-ink)' }} />
        </button>

        {/* Native popover="auto" (NO role="menu" per modern-web-guidance) */}
        <div ref={trustPopoverRef} id="sv-trust-popover" popover="auto" data-testid="trust-popover" className="sv-popover">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[14px]" style={{ fontWeight: 600 }}>
              {t.trustBoundary}
            </span>
            {activeWorkspace && (
              <div role="group" aria-label={t.trustScopeAria} className="sv-seg">
                {(
                  [
                    { value: 'workspace', label: t.scopeWorkspace },
                    { value: 'session', label: t.scopeSession },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`trust-scope-${opt.value}`}
                    aria-pressed={effectiveScope === opt.value}
                    onClick={() => {
                      onChangeTrustScope(opt.value);
                      onChangeTrustMode(activeTrustMode, opt.value);
                    }}
                    className="sv-seg-btn"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {TRUST_MODES.map((mode) => {
            const opt = t.trustModes[mode];
            const selected = mode === activeTrustMode;
            return (
              <button
                key={mode}
                type="button"
                data-testid={`trust-mode-${mode}`}
                aria-pressed={selected}
                onClick={() => {
                  onChangeTrustMode(mode, effectiveScope);
                  trustPopoverRef.current?.hidePopover?.();
                }}
                className="sv-option border-t"
                style={{ borderColor: 'var(--sv-border)', paddingBlock: 10, alignItems: 'start' }}
              >
                <span
                  className="sv-mark mt-[7px]"
                  data-kind="ink"
                  style={{ visibility: selected ? 'visible' : 'hidden' }}
                  aria-hidden="true"
                />
                <span className="flex flex-col">
                  <span style={{ color: selected ? 'var(--sv-ink)' : 'var(--sv-ink-muted)' }}>{opt.label}</span>
                  <span className="text-xs" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 400 }}>
                    {opt.desc}
                  </span>
                </span>
              </button>
            );
          })}

          <p
            className="m-0 px-4 pt-2.5 pb-3 border-t text-[11.5px] leading-[1.6]"
            style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
          >
            {t.boundaryNote}
          </p>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-testid="theme-cycle-btn"
            className="sv-btn sv-btn-ghost sv-btn-icon"
            aria-label={themeToggleLabel}
            title={themeToggleLabel}
            onClick={onToggleTheme}
          >
            {renderThemeIcon()}
          </button>
          <button
            type="button"
            data-testid="open-settings-btn"
            className="sv-btn sv-btn-ghost sv-btn-icon"
            aria-label={t.openSettings}
            title={t.settings}
            onClick={onOpenSettings}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </nav>
  );
}
