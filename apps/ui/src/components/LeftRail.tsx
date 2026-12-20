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

const TRUST_MODE_OPTIONS: {
  value: TrustMode;
  shortLabel: string;
  label: string;
  desc: string;
}[] = [
  {
    value: 'ask',
    shortLabel: '每次问我',
    label: '每次问我',
    desc: '只读放行；写文件与命令前确认',
  },
  {
    value: 'workspace',
    shortLabel: '本目录放行',
    label: '本目录放行',
    desc: '目录内写文件放行；exec 与配置写确认',
  },
  {
    value: 'trust',
    shortLabel: '信任模式',
    label: '信任模式',
    desc: '常规工具放行；配置写与高危命令确认',
  },
];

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
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [trustPopoverOpen, setTrustPopoverOpen] = useState(false);
  const trustPopoverRef = useRef<HTMLDivElement | null>(null);

  const effectiveScope: TrustScope = activeWorkspace ? trustScope : 'session';
  const activeTrustOption =
    TRUST_MODE_OPTIONS.find((opt) => opt.value === activeTrustMode) ?? TRUST_MODE_OPTIONS[0];
  const themeToggleLabel =
    resolvedTheme === 'dark' ? '切换至晨纸主题' : '切换至星夜主题';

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
        aria-label="会话侧栏（折叠）"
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
            aria-label="展开侧栏"
            title="展开侧栏"
            onClick={onToggleCollapse}
          >
            <PanelLeftOpen size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sv-btn sv-btn-line sv-btn-icon"
            aria-label="新对话"
            title="新对话"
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
            aria-label="打开设置 (⌘,)"
            title="设置 (⌘,)"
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
      aria-label="会话侧栏"
      className="flex flex-col min-h-0 px-4 pb-3.5 border-r"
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

      <div data-tauri-drag-region className="h-12 shrink-0 flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <StarVesselMark size={19} className="shrink-0" />
          <span className="text-[15px] leading-none truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
            星舟
          </span>
        </div>
        <button
          type="button"
          className="sv-btn sv-btn-ghost sv-btn-icon"
          style={{ color: 'var(--sv-ink-subtle)' }}
          aria-label="收起侧栏"
          title="收起侧栏"
          onClick={onToggleCollapse}
        >
          <PanelLeftClose size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="pt-2 pb-3.5 shrink-0 grid grid-cols-[minmax(0,1fr)_32px] gap-2">
        <button
          type="button"
          data-testid="new-chat-session"
          className="sv-btn sv-btn-line h-8 justify-start gap-2"
          onClick={() => onCreateSession(false)}
        >
          <Plus size={13} aria-hidden="true" />
          新对话
        </button>
        <button
          type="button"
          data-testid="new-workspace-session"
          className="sv-btn sv-btn-icon-md"
          style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-muted)' }}
          aria-label="打开本地项目目录"
          title="打开本地项目目录"
          onClick={() => onCreateSession(true)}
        >
          <FolderOpen size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="sv-field-line shrink-0 flex items-center gap-2">
        <label htmlFor="sv-session-search" className="sv-sr-only">
          搜索会话
        </label>
        <Search size={13} aria-hidden="true" className="shrink-0" style={{ color: 'var(--sv-ink-subtle)' }} />
        <input
          id="sv-session-search"
          data-testid="session-search-input"
          type="search"
          value={query}
          onChange={(e) => void handleQueryChange(e.target.value)}
          placeholder="搜索会话"
          className="sv-bare-input w-full h-8 text-[13px]"
          style={{ color: 'var(--sv-ink)' }}
        />
      </div>

      <div className="sv-label shrink-0 pt-[22px] pb-2">
        {hits ? `命中 ${hits.length} 条可见文本` : `会话 · ${sessions.length}`}
      </div>

      {/* Session list or search hits */}
      <div className="sv-scroll flex-1 min-h-0 -mr-4 pr-4" style={{ scrollbarGutter: 'auto' }}>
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
            还没有会话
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
                        删除「{s.title}」？
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button type="button" className="sv-btn sv-btn-ghost text-xs" onClick={() => setConfirmDeleteId(null)}>
                          取消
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
                          确认删除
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
                          className="text-[14px] truncate leading-snug"
                          style={{
                            color: isActive ? 'var(--sv-ink)' : 'var(--sv-ink-muted)',
                            fontWeight: isActive ? 600 : 400,
                          }}
                        >
                          {s.title}
                        </span>
                        <span className="sv-mono sv-tabular text-[11.5px] truncate" style={{ color: 'var(--sv-ink-subtle)' }}>
                          {dirName ?? '纯对话'}
                          {timeStr ? ` · ${timeStr}` : ''}
                        </span>
                      </button>

                      <span className="flex items-center gap-1">
                        {sessions.length > 1 && (
                          <button
                            type="button"
                            data-testid={`delete-session-${s.id}`}
                            aria-label={`删除会话 ${s.title}`}
                            title="删除此会话"
                            onClick={() => setConfirmDeleteId(s.id)}
                            className="p-1 bg-transparent border-0 cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                            style={{ color: 'var(--sv-ink-subtle)' }}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        )}
                        {s.needsAttention && (
                          <span className="sv-mark" data-kind="wait" role="img" aria-label="有待确认操作" title="有待确认操作" />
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

      {/* Footer: honest boundary note, trust mode (native popover="auto"), theme, settings */}
      <div className="shrink-0 pt-3 flex flex-col gap-2.5">
        <p className="m-0 text-[11.5px] leading-[1.55]" style={{ color: 'var(--sv-ink-subtle)' }}>
          文件工具限工作区；exec 以当前用户权限运行，无系统沙箱。
        </p>
        <div className="pt-2.5 border-t flex items-center justify-between gap-2" style={{ borderColor: 'var(--sv-border)' }}>
          <button
            type="button"
            data-testid="trust-popover-trigger"
            popoverTarget="sv-trust-popover"
            aria-expanded={trustPopoverOpen}
            className="sv-trust-trigger sv-link inline-flex items-center gap-1.5 h-7 min-w-0 text-[13px]"
            title="切换信任边界与权限模式"
          >
            <span style={{ color: 'var(--sv-ink-subtle)' }}>信任</span>
            <span className="truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              {activeTrustOption.shortLabel}
            </span>
            <ChevronDown size={12} aria-hidden="true" style={{ color: 'var(--sv-ink)' }} />
          </button>

          {/* Native popover="auto" (NO role="menu" per modern-web-guidance/viewport-aware-dropdowns) */}
          <div ref={trustPopoverRef} id="sv-trust-popover" popover="auto" data-testid="trust-popover" className="sv-popover">
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="text-[14px]" style={{ fontWeight: 600 }}>
                信任边界
              </span>
              {activeWorkspace && (
                <div role="group" aria-label="信任模式作用域" className="sv-seg">
                  {(
                    [
                      { value: 'workspace', label: '本目录' },
                      { value: 'session', label: '本会话' },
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

            {TRUST_MODE_OPTIONS.map((opt) => {
              const selected = opt.value === activeTrustMode;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`trust-mode-${opt.value}`}
                  aria-pressed={selected}
                  onClick={() => {
                    onChangeTrustMode(opt.value, effectiveScope);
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
              文件工具限工作区；exec 以当前用户权限运行，无系统沙箱。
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
              aria-label="打开设置 (⌘,)"
              title="设置 (⌘,)"
              onClick={onOpenSettings}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </nav>
  );
}
