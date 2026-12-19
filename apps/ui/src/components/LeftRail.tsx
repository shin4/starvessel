import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  FolderOpen,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2,
} from 'lucide-react';
import type { SearchHit, SessionSummary, TrustMode, TrustScope } from '../core/client';
import { formatSessionTime } from '../core/stream-reducer';
import type { ResolvedTheme } from '../hooks/useTheme';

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
    label: '每次问我 (Ask)',
    desc: '只读自动放行；写文件与运行命令前原地弹窗确认。',
  },
  {
    value: 'workspace',
    shortLabel: '本目录放行',
    label: '本目录放行',
    desc: '当前目录内文件写入放行；exec 与配置写仍提醒。',
  },
  {
    value: 'trust',
    shortLabel: '信任模式',
    label: '信任模式',
    desc: '常规工具自动放行；配置写与高危命令始终确认。',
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
    resolvedTheme === 'dark' ? '切换至晨纸浅色主题' : '切换至星夜深色主题';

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
      <Sun size={15} aria-hidden="true" />
    ) : (
      <Moon size={15} aria-hidden="true" />
    );

  if (collapsed) {
    return (
      <nav
        aria-label="会话侧栏（折叠）"
        className="flex flex-col items-center justify-between pb-3 px-1.5 border-r"
        style={{
          backgroundColor: 'var(--sv-surface)',
          borderColor: 'var(--sv-border)',
          paddingTop: macOverlay ? '38px' : '12px',
        }}
      >
        {macOverlay && (
          <div
            data-tauri-drag-region
            className="fixed top-0 left-0 w-[78px] h-[36px]"
            aria-hidden="true"
          />
        )}
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            className="sv-btn sv-btn-ghost"
            aria-label="展开侧栏"
            title="展开侧栏"
            onClick={onToggleCollapse}
          >
            <PanelLeftOpen size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sv-btn sv-btn-ghost"
            aria-label="新对话"
            title="新对话"
            onClick={() => onCreateSession(false)}
          >
            <Plus size={16} aria-hidden="true" />
          </button>
          <div className="mt-2 flex flex-col items-center gap-1.5">
            {sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-label={s.title}
                title={s.title}
                onClick={() => onSelectSession(s.id)}
                className="w-8 h-8 rounded-[8px] flex items-center justify-center border cursor-pointer sv-mono text-xs"
                style={{
                  backgroundColor: s.id === activeSessionId ? 'var(--sv-card)' : 'transparent',
                  borderColor: s.id === activeSessionId ? 'var(--sv-border-strong)' : 'transparent',
                  color: s.id === activeSessionId ? 'var(--sv-ink)' : 'var(--sv-ink-muted)',
                }}
              >
                {s.title.slice(0, 1)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col items-center gap-1.5">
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
            <Settings size={15} aria-hidden="true" />
          </button>
        </div>
      </nav>
    );
  }

  return (
    <nav
      aria-label="会话侧栏"
      className="flex flex-col min-h-0 border-r"
      style={{
        backgroundColor: 'var(--sv-surface)',
        borderColor: 'var(--sv-border)',
      }}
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

      {/* Quiet Brand Header (no technical subtitle noise) */}
      <div
        data-tauri-drag-region
        className="h-12 shrink-0 px-3 flex items-center justify-between"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="inline-flex items-center justify-center w-5 h-5 rounded-[5px] sv-mono text-[11px]"
            style={{
              backgroundColor: 'var(--sv-card)',
              border: '1px solid var(--sv-border-strong)',
              color: 'var(--sv-ink)',
              fontWeight: 600,
            }}
            aria-hidden="true"
          >
            ◎
          </span>
          <span className="text-[0.875rem] leading-none truncate" style={{ fontWeight: 600 }}>
            星舟
          </span>
        </div>
        <button
          type="button"
          className="sv-btn sv-btn-ghost sv-btn-icon"
          aria-label="收起侧栏"
          title="收起侧栏"
          onClick={onToggleCollapse}
        >
          <PanelLeftClose size={15} aria-hidden="true" />
        </button>
      </div>

      {/* Primary Action Row (+ 新对话 + compact folder icon) & Quiet Search */}
      <div className="px-3 pb-2.5 space-y-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="new-chat-session"
            className="sv-btn flex-1 h-8 text-xs justify-center"
            style={{ fontWeight: 600 }}
            onClick={() => onCreateSession(false)}
          >
            <Plus size={13} aria-hidden="true" />
            新对话
          </button>
          <button
            type="button"
            data-testid="new-workspace-session"
            className="sv-btn sv-btn-icon-md shrink-0"
            aria-label="打开本地项目目录"
            title="打开本地项目目录"
            onClick={() => onCreateSession(true)}
          >
            <FolderOpen size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="relative">
          <label htmlFor="sv-session-search" className="sv-sr-only">
            搜索会话
          </label>
          <Search
            size={13}
            aria-hidden="true"
            className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--sv-ink-subtle)' }}
          />
          <input
            id="sv-session-search"
            data-testid="session-search-input"
            type="search"
            value={query}
            onChange={(e) => void handleQueryChange(e.target.value)}
            placeholder="搜索会话…"
            className="w-full h-[30px] pl-7 pr-2.5 rounded-[7px] text-xs"
            style={{
              backgroundColor: 'var(--sv-card)',
              border: '1px solid var(--sv-border)',
              color: 'var(--sv-ink)',
            }}
          />
        </div>
      </div>

      {/* Session List or Search Hits */}
      <div className="sv-scroll flex-1 min-h-0 px-2 pb-2">
        {hits ? (
          <div className="space-y-1">
            <div className="px-1.5 py-1 text-[11px] sv-tabular" style={{ color: 'var(--sv-ink-subtle)' }}>
              命中 {hits.length} 条可见文本
            </div>
            {hits.map((hit) => (
              <button
                key={`${hit.sessionId}-${hit.entryId}`}
                type="button"
                onClick={() => {
                  onSelectSession(hit.sessionId);
                  setQuery('');
                  setHits(null);
                }}
                className="w-full text-left px-2.5 py-2 rounded-[6px] border cursor-pointer space-y-0.5"
                style={{
                  backgroundColor: 'var(--sv-card)',
                  borderColor: 'var(--sv-border)',
                }}
              >
                <div className="text-xs truncate" style={{ fontWeight: 600, color: 'var(--sv-ink)' }}>
                  {hit.sessionTitle}
                </div>
                <div className="text-[11px] line-clamp-2" style={{ color: 'var(--sv-ink-muted)' }}>
                  {hit.snippet}
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div>
            {sessions.length > 0 && (
              <div
                className="px-2 pt-1 pb-1.5 text-[11px]"
                style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}
              >
                最近会话
              </div>
            )}
            <ul className="m-0 p-0 list-none space-y-0.5">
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
                        className="px-2.5 py-2 rounded-[7px] border space-y-1.5"
                        style={{
                          backgroundColor: 'var(--sv-danger-wash)',
                          borderColor: 'var(--sv-danger)',
                        }}
                      >
                        <div className="text-[11px] truncate" style={{ color: 'var(--sv-danger)', fontWeight: 600 }}>
                          删除「{s.title}」？
                        </div>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            className="sv-btn text-[11px]"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            data-testid={`confirm-delete-${s.id}`}
                            className="sv-btn text-[11px]"
                            style={{
                              backgroundColor: 'var(--sv-danger)',
                              borderColor: 'var(--sv-danger)',
                              color: '#FFFFFF',
                              fontWeight: 600,
                            }}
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
                      <div
                        className="rounded-[7px] transition-colors flex items-stretch hover:bg-[var(--sv-hover)]"
                        style={{
                          backgroundColor: isActive ? 'var(--sv-hover)' : 'transparent',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectSession(s.id)}
                          className="flex-1 min-w-0 text-left px-2.5 py-2 bg-transparent border-0 cursor-pointer"
                          aria-current={isActive ? 'page' : undefined}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              className="text-[13px] truncate leading-snug"
                              style={{
                                color: isActive ? 'var(--sv-ink)' : 'var(--sv-ink-muted)',
                                fontWeight: isActive ? 600 : 400,
                              }}
                            >
                              {s.title}
                            </span>
                            {s.needsAttention && (
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: 'var(--sv-amber)' }}
                                title="有待确认操作"
                              />
                            )}
                          </div>
                          <div
                            className="mt-0.5 flex items-center gap-1.5 text-[11px] truncate"
                            style={{ color: 'var(--sv-ink-subtle)' }}
                          >
                            <span className="inline-flex items-center gap-1 truncate">
                              {dirName ? (
                                <>
                                  <FolderOpen size={10} aria-hidden="true" className="shrink-0" />
                                  <span className="sv-mono truncate">{dirName}</span>
                                </>
                              ) : (
                                '纯对话'
                              )}
                            </span>
                            {timeStr && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="sv-mono sv-tabular shrink-0">{timeStr}</span>
                              </>
                            )}
                          </div>
                        </button>

                        {sessions.length > 1 && (
                          <button
                            type="button"
                            data-testid={`delete-session-${s.id}`}
                            aria-label={`删除会话 ${s.title}`}
                            title="删除此会话"
                            onClick={() => setConfirmDeleteId(s.id)}
                            className="px-1.5 bg-transparent border-0 cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                            style={{ color: 'var(--sv-ink-subtle)' }}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      {/* Ultra-Lean 1-Row Footer: Trust Pill (native popover="auto") + Theme Cycle + Settings */}
      <div
        className="shrink-0 px-3 py-2.5 border-t flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <button
          type="button"
          data-testid="trust-popover-trigger"
          popoverTarget="sv-trust-popover"
          aria-expanded={trustPopoverOpen}
          className="sv-trust-trigger sv-btn h-7 px-2.5 text-xs min-w-0"
          style={{ fontWeight: 600 }}
          title="切换信任边界与权限模式"
        >
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{
              backgroundColor:
                activeTrustMode === 'workspace' ? 'var(--sv-ok)' : 'var(--sv-amber)',
            }}
            aria-hidden="true"
          />
          <span className="truncate">{activeTrustOption.shortLabel}</span>
          <ChevronDown size={11} aria-hidden="true" style={{ color: 'var(--sv-ink-subtle)' }} />
        </button>

        {/* Native popover="auto" (NO role="menu" per modern-web-guidance/viewport-aware-dropdowns) */}
        <div
          ref={trustPopoverRef}
          id="sv-trust-popover"
          popover="auto"
          data-testid="trust-popover"
          className="sv-popover space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              信任边界
            </span>
            {activeWorkspace && (
              <div
                role="group"
                aria-label="信任模式作用域"
                className="inline-flex rounded-[5px] border overflow-hidden text-[10.5px]"
                style={{ borderColor: 'var(--sv-border)', backgroundColor: 'var(--sv-surface)' }}
              >
                {(
                  [
                    { value: 'workspace', label: '本目录' },
                    { value: 'session', label: '本会话' },
                  ] as const
                ).map((opt) => {
                  const active = effectiveScope === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      data-testid={`trust-scope-${opt.value}`}
                      aria-pressed={active}
                      onClick={() => {
                        onChangeTrustScope(opt.value);
                        onChangeTrustMode(activeTrustMode, opt.value);
                      }}
                      className="px-2 py-0.5 border-0 cursor-pointer"
                      style={{
                        backgroundColor: active ? 'var(--sv-card)' : 'transparent',
                        color: active ? 'var(--sv-ink)' : 'var(--sv-ink-subtle)',
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-1">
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
                  className="w-full text-left px-2.5 py-2 rounded-[6px] border cursor-pointer transition-colors"
                  style={{
                    backgroundColor: selected ? 'var(--sv-amber-wash)' : 'var(--sv-bg)',
                    borderColor: selected ? 'var(--sv-amber-border)' : 'var(--sv-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span
                      style={{
                        color: selected ? 'var(--sv-amber-ink)' : 'var(--sv-ink)',
                        fontWeight: 600,
                      }}
                    >
                      {opt.label}
                    </span>
                    {selected && (
                      <Check size={12} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--sv-ink-muted)' }}>
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>

          <p
            className="m-0 pt-2 border-t text-[11px] leading-[1.45]"
            style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
          >
            内置文件工具严守工作区；本地 exec 以当前用户权限运行，无系统沙箱。
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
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
            <Settings size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
    </nav>
  );
}
