import { useState } from 'react';
import {
  FlaskConical,
  FolderOpen,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Shield,
  Sun,
  Trash2,
} from 'lucide-react';
import type { SearchHit, SessionSummary, TrustMode, TrustScope } from '../core/client';
import type { ResolvedTheme, ThemePreference } from '../hooks/useTheme';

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
  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  onSetTheme: (pref: ThemePreference) => void;
  spikeOpen: boolean;
  onToggleSpike: () => void;
  onOpenSettings: () => void;
  runtimeMode: 'tauri' | 'fixture';
  macOverlay?: boolean;
}

const TRUST_MODE_OPTIONS: {
  value: TrustMode;
  label: string;
  shortDesc: string;
}[] = [
  { value: 'ask', label: '每次问我 (Ask)', shortDesc: '写与命令均确认' },
  { value: 'workspace', label: '本目录放行', shortDesc: 'exec 无沙箱' },
  { value: 'trust', label: '信任模式', shortDesc: '配置写仍确认' },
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
  themePreference,
  resolvedTheme,
  onSetTheme,
  spikeOpen,
  onToggleSpike,
  onOpenSettings,
  runtimeMode,
  macOverlay = false,
}: LeftRailProps) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [showTrustInfo, setShowTrustInfo] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const effectiveScope: TrustScope = activeWorkspace ? trustScope : 'session';

  const handleQueryChange = async (value: string) => {
    setQuery(value);
    if (!value.trim()) {
      setHits(null);
      return;
    }
    const found = await onSearch(value);
    setHits(found);
  };

  if (collapsed) {
    return (
      <nav
        aria-label="会话与工作区侧栏（折叠）"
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
            aria-label="新建工作台会话"
            title="新建工作台会话"
            onClick={() => onCreateSession(true)}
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

        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            className="sv-btn sv-btn-ghost"
            aria-label={resolvedTheme === 'dark' ? '切换至晨纸浅色主题' : '切换至星夜深色主题'}
            title={resolvedTheme === 'dark' ? '切换晨纸主题' : '切换星夜主题'}
            onClick={() => onSetTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          >
            {resolvedTheme === 'dark' ? (
              <Sun size={15} aria-hidden="true" />
            ) : (
              <Moon size={15} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="sv-btn sv-btn-ghost"
            aria-label="打开工作台设置 (⌘,)"
            title="工作台设置 (⌘,)"
            onClick={onOpenSettings}
          >
            <Settings size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sv-btn sv-btn-ghost"
            aria-label="切换 M0-1 验证台"
            title="M0-1 验证台"
            onClick={onToggleSpike}
            style={spikeOpen ? { color: 'var(--sv-amber-ink)' } : undefined}
          >
            <FlaskConical size={15} aria-hidden="true" />
          </button>
        </div>
      </nav>
    );
  }

  return (
    <nav
      aria-label="会话与工作区侧栏"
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

      {/* Brand & collapse header */}
      <div
        data-tauri-drag-region
        className="h-12 shrink-0 px-3 flex items-center justify-between border-b"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="inline-flex items-center justify-center w-6 h-6 rounded-[4px] sv-mono text-xs"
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
          <div className="min-w-0">
            <div className="text-[0.8125rem] leading-tight truncate" style={{ fontWeight: 600 }}>
              星舟 StarVessel
            </div>
            <div className="text-[11px] leading-tight" style={{ color: 'var(--sv-ink-subtle)' }}>
              {runtimeMode === 'tauri' ? 'Tauri 本地内核' : '明窗书桌 · Fixture'}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="sv-btn sv-btn-ghost"
          aria-label="收起侧栏"
          title="收起侧栏"
          onClick={onToggleCollapse}
        >
          <PanelLeftClose size={15} aria-hidden="true" />
        </button>
      </div>

      {/* Actions & Search */}
      <div className="p-2.5 space-y-2 shrink-0">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            data-testid="new-workspace-session"
            className="sv-btn text-xs justify-start"
            onClick={() => onCreateSession(true)}
          >
            <FolderOpen size={13} aria-hidden="true" />
            打开目录
          </button>
          <button
            type="button"
            data-testid="new-chat-session"
            className="sv-btn text-xs justify-start"
            onClick={() => onCreateSession(false)}
          >
            <Plus size={13} aria-hidden="true" />
            纯对话
          </button>
        </div>

        <div className="relative">
          <label htmlFor="sv-session-search" className="sv-sr-only">
            检索会话记录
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
            placeholder="搜索中文/路径 (1-2 字直达)"
            className="w-full pl-7 pr-2.5 py-1.5 rounded-[8px] text-xs"
            style={{
              backgroundColor: 'var(--sv-card)',
              border: '1px solid var(--sv-border)',
              color: 'var(--sv-ink)',
            }}
          />
        </div>
      </div>

      {/* Session list or search hits */}
      <div className="sv-scroll flex-1 min-h-0 px-2 pb-2">
        {hits ? (
          <div className="space-y-1">
            <div className="px-1.5 py-1 text-[11px] sv-tabular" style={{ color: 'var(--sv-ink-subtle)' }}>
              命中 {hits.length} 条可见文本（零 JSON 键名误命中）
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
          <ul className="m-0 p-0 list-none space-y-1">
            {sessions.map((s) => {
              const isActive = s.id === activeSessionId;
              const isConfirmingDelete = confirmDeleteId === s.id;
              return (
                <li key={s.id} className="group relative">
                  {isConfirmingDelete ? (
                    <div
                      className="px-2.5 py-2 rounded-[8px] border space-y-1.5"
                      style={{
                        backgroundColor: 'var(--sv-danger-wash)',
                        borderColor: 'var(--sv-danger)',
                      }}
                    >
                      <div className="text-[11px] truncate" style={{ color: 'var(--sv-danger)', fontWeight: 600 }}>
                        删除会话「{s.title}」？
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
                      className="rounded-[8px] border transition-colors flex items-stretch"
                      style={{
                        backgroundColor: isActive ? 'var(--sv-card)' : 'transparent',
                        borderColor: isActive ? 'var(--sv-border-strong)' : 'transparent',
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
                            className="text-xs truncate"
                            style={{
                              color: 'var(--sv-ink)',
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
                          className="mt-1 flex items-center justify-between gap-1 text-[11px]"
                          style={{ color: 'var(--sv-ink-subtle)' }}
                        >
                          <span className="inline-flex items-center gap-1 truncate sv-mono">
                            {s.workspace ? (
                              s.workspace.split('/').pop()
                            ) : (
                              <>
                                <MessageSquare size={10} aria-hidden="true" />
                                纯对话
                              </>
                            )}
                          </span>
                          <span className="sv-mono truncate max-w-[84px]">{s.model}</span>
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
        )}
      </div>

      {/* Bottom controls: TrustMode (+ workspace/session scope), Theme switcher, Settings, M0-1 Spike */}
      <div
        className="shrink-0 p-2.5 border-t space-y-2.5"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        {/* TrustMode selector + workspace/session scope */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-1">
            <label
              htmlFor="sv-trust-select"
              className="inline-flex items-center gap-1 text-[11px]"
              style={{ color: 'var(--sv-ink-muted)', fontWeight: 600 }}
            >
              <Shield size={12} aria-hidden="true" />
              信任边界
            </label>
            <div className="flex items-center gap-1.5">
              {activeWorkspace && (
                <div
                  role="group"
                  aria-label="信任模式作用域"
                  className="inline-flex rounded-[4px] border overflow-hidden text-[10px]"
                  style={{ borderColor: 'var(--sv-border)' }}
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
                        className="px-1.5 py-0.5 border-0 cursor-pointer"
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
              <button
                type="button"
                className="text-[11px] bg-transparent border-0 p-0 cursor-pointer underline underline-offset-2"
                style={{ color: 'var(--sv-ink-subtle)' }}
                onClick={() => setShowTrustInfo((v) => !v)}
              >
                {showTrustInfo ? '收起' : '说明'}
              </button>
            </div>
          </div>
          <select
            id="sv-trust-select"
            data-testid="trust-mode-select"
            value={activeTrustMode}
            onChange={(e) => onChangeTrustMode(e.target.value as TrustMode, effectiveScope)}
            className="w-full px-2 py-1.5 rounded-[8px] text-xs cursor-pointer"
            style={{
              backgroundColor: 'var(--sv-card)',
              border: '1px solid var(--sv-border-strong)',
              color: 'var(--sv-ink)',
            }}
          >
            {TRUST_MODE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label} · {opt.shortDesc}
              </option>
            ))}
          </select>
          {showTrustInfo && (
            <p
              className="m-0 p-2 rounded-[4px] text-[11px] leading-[1.5]"
              style={{
                backgroundColor: 'var(--sv-card)',
                border: '1px solid var(--sv-border)',
                color: 'var(--sv-ink-muted)',
              }}
            >
              内置文件工具（read/write/edit/grep/find）通过 PathFacts 严格限制在当前工作区内；本地命令（exec）未启用系统沙箱，以当前用户权限运行并配有进程树清理与高危命令提醒。
            </p>
          )}
        </div>

        {/* Theme Switcher: 晨纸 / 星夜 / 系统 */}
        <div
          className="grid grid-cols-3 gap-1 p-0.5 rounded-[8px] border"
          style={{
            backgroundColor: 'var(--sv-bg)',
            borderColor: 'var(--sv-border)',
          }}
          role="group"
          aria-label="界面主题切换"
        >
          {(
            [
              { key: 'light', label: '晨纸', icon: Sun },
              { key: 'dark', label: '星夜', icon: Moon },
              { key: 'system', label: '系统', icon: Monitor },
            ] as const
          ).map(({ key, label, icon: Icon }) => {
            const active = themePreference === key;
            return (
              <button
                key={key}
                type="button"
                data-testid={`theme-btn-${key}`}
                aria-pressed={active}
                onClick={() => onSetTheme(key)}
                className="flex items-center justify-center gap-1 py-1 rounded-[6px] text-[11px] border-0 cursor-pointer transition-colors"
                style={{
                  backgroundColor: active ? 'var(--sv-card)' : 'transparent',
                  color: active ? 'var(--sv-ink)' : 'var(--sv-ink-muted)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                <Icon size={12} aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </div>

        {/* Settings + M0-1 Spike Workbench */}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-1.5">
          <button
            type="button"
            data-testid="toggle-spike-panel"
            aria-expanded={spikeOpen}
            onClick={onToggleSpike}
            className="sv-btn justify-between text-xs min-w-0"
            style={
              spikeOpen
                ? {
                    backgroundColor: 'var(--sv-amber-wash)',
                    borderColor: 'var(--sv-amber-border)',
                    color: 'var(--sv-amber-ink)',
                    fontWeight: 600,
                  }
                : undefined
            }
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <FlaskConical size={13} aria-hidden="true" />
              <span className="truncate">M0-1 验证台</span>
            </span>
          </button>
          <button
            type="button"
            data-testid="open-settings-btn"
            className="sv-btn text-xs"
            aria-label="打开工作台设置 (⌘,)"
            title="工作台设置 (⌘,)"
            onClick={onOpenSettings}
          >
            <Settings size={13} aria-hidden="true" />
            设置
          </button>
        </div>
      </div>
    </nav>
  );
}
