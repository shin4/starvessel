import { useEffect, useRef, useState } from 'react';
import { Eye, FlaskConical, FolderOpen, GitBranch, Moon, Plus, Search, Settings, SlidersHorizontal, Sun } from 'lucide-react';
import type { ResolvedTheme } from '../hooks/useTheme';
import { useDialogLightDismiss } from '../hooks/useDialogLightDismiss';

export interface CommandPaletteAction {
  id: string;
  label: string;
  shortcut?: string;
  group: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  resolvedTheme: ResolvedTheme;
  lensOpen: boolean;
  spikeOpen: boolean;
  onToggleTheme: () => void;
  onToggleLens: () => void;
  onToggleSpike: () => void;
  onCreateWorkspaceSession: () => void;
  onCreateChatSession: () => void;
  onForkCurrent: () => void;
  onOpenRules: () => void;
  onOpenSettings: () => void;
}

/**
 * Native <dialog> command palette (`⌘K` / `Ctrl+K`) following modern-web-guidance/dialog:
 * - Uses native `showModal()` (browser handles inert backdrop, focus trap, Esc, focus return).
 * - Uses `closedby="any"` + pointerdown/pointerup outside-click fallback for Safari.
 * - Single-line search input uses IME-safe Enter check (`isComposing || keyCode === 229`).
 */
export function CommandPalette({
  open,
  onClose,
  resolvedTheme,
  lensOpen,
  spikeOpen,
  onToggleTheme,
  onToggleLens,
  onToggleSpike,
  onCreateWorkspaceSession,
  onCreateChatSession,
  onForkCurrent,
  onOpenRules,
  onOpenSettings,
}: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [query, setQuery] = useState('');

  const actions: CommandPaletteAction[] = [
    {
      id: 'toggle-lens',
      label: lensOpen ? '收起明窗透视（4 拍循环与 4 桶上下文）' : '展开明窗透视（4 拍循环与 4 桶上下文）',
      shortcut: '⌘.',
      group: '视图',
      run: onToggleLens,
    },
    {
      id: 'toggle-theme',
      label: resolvedTheme === 'dark' ? '切换至晨纸前卫白主题 (#F7F6F3)' : '切换至碳黑星夜主题 (#0B0C0E)',
      group: '外观',
      run: onToggleTheme,
    },
    {
      id: 'toggle-spike',
      label: spikeOpen ? '收起 M0-1 技术门禁验证台' : '打开 M0-1 技术门禁验证台 (FPS / IME / CSP)',
      group: '验证',
      run: onToggleSpike,
    },
    {
      id: 'new-workspace',
      label: '打开本地工作区目录新建会话',
      group: '会话',
      run: onCreateWorkspaceSession,
    },
    {
      id: 'new-chat',
      label: '新建纯对话会话（无目录、零本地写入权限）',
      group: '会话',
      run: onCreateChatSession,
    },
    {
      id: 'fork',
      label: '从当前轮分叉试新思路（磁盘文件保持原样）',
      shortcut: '⌘⇧F',
      group: '会话',
      run: onForkCurrent,
    },
    {
      id: 'open-rules',
      label: '打开 5 槽循环规则轨道（💬 提醒 / ⚙️ 执行）',
      shortcut: '⌘⇧R',
      group: '规则',
      run: onOpenRules,
    },
    {
      id: 'open-settings',
      label: '打开工作台设置（BYOK 钥匙串与协同引擎）',
      shortcut: '⌘,',
      group: '设置',
      run: onOpenSettings,
    },
  ];

  const filtered = actions.filter((a) =>
    `${a.label} ${a.group}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setQuery('');
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback light-dismiss for Safari (where HTMLDialogElement.closedBy is unsupported)
  useDialogLightDismiss(dialogRef);

  const iconFor = (id: string) => {
    switch (id) {
      case 'toggle-lens':
        return <Eye size={14} aria-hidden="true" />;
      case 'toggle-theme':
        return resolvedTheme === 'dark' ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />;
      case 'toggle-spike':
        return <FlaskConical size={14} aria-hidden="true" />;
      case 'new-workspace':
        return <FolderOpen size={14} aria-hidden="true" />;
      case 'fork':
        return <GitBranch size={14} aria-hidden="true" />;
      case 'open-rules':
        return <SlidersHorizontal size={14} aria-hidden="true" />;
      case 'open-settings':
        return <Settings size={14} aria-hidden="true" />;
      default:
        return <Plus size={14} aria-hidden="true" />;
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="sv-dialog"
      aria-labelledby="sv-cmd-title"
      closedby="any"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="p-3 border-b flex items-center gap-2" style={{ borderColor: 'var(--sv-border)' }}>
        <h1 id="sv-cmd-title" className="sv-sr-only">
          全局命令面板
        </h1>
        <Search size={15} aria-hidden="true" style={{ color: 'var(--sv-ink-subtle)' }} />
        <label htmlFor="sv-cmd-input" className="sv-sr-only">
          搜索命令
        </label>
        <input
          id="sv-cmd-input"
          type="search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              const first = filtered[0];
              if (first) {
                first.run();
                onClose();
              }
            }
          }}
          placeholder="输入命令或切换视图（支持中文检索）…"
          className="flex-1 bg-transparent border-0 outline-none text-sm"
          style={{ color: 'var(--sv-ink)' }}
        />
        <button type="button" className="sv-btn sv-btn-ghost text-xs" onClick={onClose}>
          Esc
        </button>
      </div>

      <ul className="m-0 p-1.5 list-none max-h-72 overflow-y-auto space-y-0.5">
        {filtered.length === 0 ? (
          <li className="px-3 py-4 text-xs text-center" style={{ color: 'var(--sv-ink-subtle)' }}>
            没有匹配的命令
          </li>
        ) : (
          filtered.map((action) => (
            <li key={action.id}>
              <button
                type="button"
                onClick={() => {
                  action.run();
                  onClose();
                }}
                className="w-full px-3 py-2 rounded-[6px] border-0 bg-transparent hover:bg-[var(--sv-hover)] cursor-pointer flex items-center justify-between gap-3 text-left"
                style={{ color: 'var(--sv-ink)' }}
              >
                <span className="inline-flex items-center gap-2.5 text-xs min-w-0">
                  <span style={{ color: 'var(--sv-ink-muted)' }}>{iconFor(action.id)}</span>
                  <span className="truncate">{action.label}</span>
                </span>
                {action.shortcut && (
                  <kbd className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                    {action.shortcut}
                  </kbd>
                )}
              </button>
            </li>
          ))
        )}
      </ul>
    </dialog>
  );
}
