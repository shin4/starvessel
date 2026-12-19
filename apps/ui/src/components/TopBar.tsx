import { Command, FolderOpen } from 'lucide-react';
import type { ContextSnapshot, SessionSummary } from '../core/client';

export interface TopBarProps {
  session: SessionSummary;
  context: ContextSnapshot;
  lensOpen: boolean;
  onToggleLens: () => void;
  onOpenCommandPalette: () => void;
  onRevealWorkspace: () => void;
  onPickWorkspace: () => void;
}

/**
 * Single crisp 48px Avant-Garde Swiss hairline header.
 */
export function TopBar({
  session,
  context,
  lensOpen,
  onToggleLens,
  onOpenCommandPalette,
  onRevealWorkspace,
  onPickWorkspace,
}: TopBarProps) {
  const usagePct = Math.min(
    100,
    Math.round((context.totalTokens / Math.max(1, context.limitTokens)) * 100),
  );
  const workspaceDirName = session.workspace
    ? session.workspace.split(/[\\/]/).filter(Boolean).pop() ?? session.workspace
    : null;

  return (
    <header
      className="h-12 shrink-0 px-7 border-b flex items-center justify-between gap-3"
      style={{
        backgroundColor: 'var(--sv-bg)',
        borderColor: 'var(--sv-border)',
      }}
      data-tauri-drag-region
    >
      <div className="flex items-center gap-3 min-w-0">
        <h1
          className="m-0 text-[14px] truncate"
          style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
        >
          {session.title}
        </h1>

        {session.workspace ? (
          <button
            type="button"
            onClick={onRevealWorkspace}
            className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] border-0 text-[11.5px] sv-mono cursor-pointer truncate max-w-[210px] transition-colors"
            style={{
              backgroundColor: 'var(--sv-hover)',
              color: 'var(--sv-ink-muted)',
            }}
            title={`在文件管理器定位 ${session.workspace}`}
          >
            <FolderOpen size={11} aria-hidden="true" className="shrink-0" />
            <span className="truncate">{workspaceDirName}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onPickWorkspace}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[2px] border-0 text-[11.5px] cursor-pointer transition-colors"
            style={{
              backgroundColor: 'var(--sv-hover)',
              color: 'var(--sv-ink-muted)',
            }}
            title="绑定本地目录以启用工作区文件读写与工具"
          >
            纯对话 · + 绑定目录
          </button>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          data-testid="toggle-luminous-lens"
          aria-pressed={lensOpen}
          onClick={onToggleLens}
          title={lensOpen ? '收起明窗透视 (⌘.)' : '展开明窗透视 (⌘.)'}
          className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-[2px] border text-[11.5px] sv-mono cursor-pointer transition-opacity hover:opacity-90"
          style={
            lensOpen
              ? {
                  backgroundColor: 'var(--sv-ink)',
                  borderColor: 'var(--sv-ink)',
                  color: 'var(--sv-bg)',
                  fontWeight: 600,
                }
              : {
                  backgroundColor: 'transparent',
                  borderColor: 'var(--sv-border-strong)',
                  color: 'var(--sv-ink-muted)',
                }
          }
        >
          <span
            className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: lensOpen ? 'var(--sv-amber)' : 'var(--sv-ink-subtle)' }}
            aria-hidden="true"
          />
          <span className="sv-tabular">明窗 {usagePct}%</span>
        </button>

        <button
          type="button"
          data-testid="open-command-palette"
          className="sv-btn h-[26px] min-h-[26px] px-2 text-[11px] sv-mono"
          style={{ backgroundColor: 'transparent', color: 'var(--sv-ink-muted)' }}
          onClick={onOpenCommandPalette}
          aria-label="打开命令面板 (⌘K)"
          title="命令面板 (⌘K)"
        >
          <Command size={11} aria-hidden="true" />
          <span>K</span>
        </button>
      </div>
    </header>
  );
}
