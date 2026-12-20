import type { SessionSummary } from '../core/client';

export interface TopBarProps {
  session: SessionSummary;
  onOpenCommandPalette: () => void;
  onRevealWorkspace: () => void;
  onPickWorkspace: () => void;
}

/**
 * Single 48px hairline header: session title, workspace, model, ⌘K.
 * The context readout lives on the ruler at the right edge, not here.
 */
export function TopBar({ session, onOpenCommandPalette, onRevealWorkspace, onPickWorkspace }: TopBarProps) {
  const workspaceDirName = session.workspace
    ? session.workspace.split(/[\\/]/).filter(Boolean).pop() ?? session.workspace
    : null;

  return (
    <header
      className="h-12 shrink-0 px-8 border-b flex items-center justify-between gap-4"
      style={{ borderColor: 'var(--sv-border)' }}
      data-tauri-drag-region
    >
      <div className="flex items-baseline gap-3 min-w-0">
        <h1 className="m-0 text-[14px] truncate" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
          {session.title}
        </h1>

        {session.workspace ? (
          <button
            type="button"
            onClick={onRevealWorkspace}
            className="sv-link sv-mono hidden sm:inline text-xs truncate max-w-[220px]"
            title={`在文件管理器定位 ${session.workspace}`}
          >
            {workspaceDirName}
          </button>
        ) : (
          <button
            type="button"
            onClick={onPickWorkspace}
            className="sv-link text-xs whitespace-nowrap"
            title="绑定本地目录以启用工作区文件读写与工具"
          >
            + 绑定目录
          </button>
        )}
      </div>

      <div className="flex items-center gap-4 shrink-0">
        {session.id && (
          <span className="sv-mono text-xs hidden md:inline" style={{ color: 'var(--sv-ink-subtle)' }}>
            {session.model}
          </span>
        )}
        <button
          type="button"
          data-testid="open-command-palette"
          className="sv-btn sv-mono h-[26px] min-h-[26px] px-2 text-[11.5px]"
          style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-muted)' }}
          onClick={onOpenCommandPalette}
          aria-label="打开命令面板 (⌘K)"
          title="命令面板 (⌘K)"
        >
          ⌘K
        </button>
      </div>
    </header>
  );
}
