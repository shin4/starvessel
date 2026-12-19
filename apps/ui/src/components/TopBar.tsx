import { Command, FolderOpen, Sparkles } from 'lucide-react';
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
 * Single clean 48px workspace header.
 * Redundant horizontal 4-beat strip was intentionally retired into the right-hand
 * Luminous Lens vertical 4-step pipeline for a calmer, content-first reading canvas.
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
      className="h-12 shrink-0 px-5 border-b flex items-center justify-between gap-3"
      style={{
        backgroundColor: 'var(--sv-bg)',
        borderColor: 'var(--sv-border)',
      }}
      data-tauri-drag-region
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <h1
          className="m-0 text-[0.875rem] truncate"
          style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
        >
          {session.title}
        </h1>

        {session.workspace ? (
          <button
            type="button"
            onClick={onRevealWorkspace}
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11.5px] sv-mono cursor-pointer truncate max-w-[210px] transition-colors hover:bg-[var(--sv-hover)]"
            style={{
              backgroundColor: 'var(--sv-surface)',
              borderColor: 'var(--sv-border)',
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
            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11.5px] cursor-pointer transition-colors hover:bg-[var(--sv-hover)]"
            style={{
              backgroundColor: 'var(--sv-surface)',
              borderColor: 'var(--sv-border)',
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
          className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full border text-xs cursor-pointer transition-colors"
          style={{
            backgroundColor: lensOpen ? 'var(--sv-amber-wash)' : 'var(--sv-surface)',
            borderColor: lensOpen ? 'var(--sv-amber-border)' : 'var(--sv-border)',
            color: lensOpen ? 'var(--sv-amber-ink)' : 'var(--sv-ink-muted)',
            fontWeight: lensOpen ? 600 : 400,
          }}
        >
          <Sparkles size={12} aria-hidden="true" />
          <span className="sv-tabular">
            明窗 · <span className="sv-mono">{usagePct}%</span>
          </span>
        </button>

        <button
          type="button"
          data-testid="open-command-palette"
          className="sv-btn text-xs"
          onClick={onOpenCommandPalette}
          aria-label="打开命令面板 (⌘K)"
          title="命令面板 (⌘K)"
        >
          <Command size={12} aria-hidden="true" />
          <span className="sv-mono text-[11px]">K</span>
        </button>
      </div>
    </header>
  );
}
