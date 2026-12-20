import { useEffect, useRef, useState } from 'react';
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
      label: lensOpen ? '收起明窗（回到刻度）' : '展开明窗（4 拍循环与 4 桶上下文）',
      shortcut: '⌘.',
      group: '视图',
      run: onToggleLens,
    },
    {
      id: 'toggle-theme',
      label: resolvedTheme === 'dark' ? '切换至晨纸主题' : '切换至星夜主题',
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
      label: '打开 5 个挂点的规则表（提醒 / 执行）',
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

  const groups = Array.from(new Set(filtered.map((a) => a.group)));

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
      <div className="h-12 px-4 border-b flex items-center gap-3" style={{ borderColor: 'var(--sv-border)' }}>
        <h1 id="sv-cmd-title" className="sv-sr-only">
          全局命令面板
        </h1>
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
          placeholder="输入命令或切换视图…"
          className="sv-bare-input flex-1 min-w-0 text-[15px]"
          style={{ color: 'var(--sv-ink)' }}
        />
        <button type="button" className="sv-link sv-mono text-[11.5px]" onClick={onClose}>
          Esc
        </button>
      </div>

      <div className="max-h-[360px] overflow-y-auto pb-2">
        {filtered.length === 0 ? (
          <p className="sv-empty px-4">没有匹配的命令</p>
        ) : (
          groups.map((group) => (
            <section key={group} aria-label={group}>
              <div className="sv-label px-4 pt-3 pb-1">{group}</div>
              <ul className="m-0 p-0 list-none">
                {filtered
                  .filter((a) => a.group === group)
                  .map((action) => (
                    <li key={action.id}>
                      <button
                        type="button"
                        data-active={action.id === filtered[0]?.id ? 'true' : 'false'}
                        onClick={() => {
                          action.run();
                          onClose();
                        }}
                        className="sv-option"
                      >
                        <span
                          className="sv-mark"
                          data-kind="ink"
                          style={{ visibility: action.id === filtered[0]?.id ? 'visible' : 'hidden' }}
                          aria-hidden="true"
                        />
                        <span className="truncate">{action.label}</span>
                        {action.shortcut && (
                          <kbd className="sv-mono text-[11.5px]" style={{ color: 'var(--sv-ink-subtle)', fontWeight: 400 }}>
                            {action.shortcut}
                          </kbd>
                        )}
                      </button>
                    </li>
                  ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </dialog>
  );
}
