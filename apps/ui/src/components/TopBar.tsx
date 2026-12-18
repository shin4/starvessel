import { Command, Eye, FolderOpen } from 'lucide-react';
import type { ContextSnapshot, LoopBeat, LoopStage, SessionSummary } from '../core/client';

export interface TopBarProps {
  session: SessionSummary;
  beat: LoopBeat;
  context: ContextSnapshot;
  lensOpen: boolean;
  onToggleLens: () => void;
  onOpenCommandPalette: () => void;
  onRevealWorkspace: () => void;
  onPickWorkspace: () => void;
}

const FOUR_BEATS: { id: string; label: string; stages: LoopStage[] }[] = [
  { id: 'context', label: '① 上下文', stages: ['assemble'] },
  { id: 'model', label: '② 思考', stages: ['reason'] },
  { id: 'tool', label: '③ 工具与规则', stages: ['check', 'act'] },
  { id: 'next', label: '④ 下一步', stages: ['next'] },
];

export function TopBar({
  session,
  beat,
  context,
  lensOpen,
  onToggleLens,
  onOpenCommandPalette,
  onRevealWorkspace,
  onPickWorkspace,
}: TopBarProps) {
  const usagePct = Math.min(100, Math.round((context.totalTokens / Math.max(1, context.limitTokens)) * 100));

  return (
    <header
      className="shrink-0 border-b"
      style={{
        backgroundColor: 'var(--sv-bg)',
        borderColor: 'var(--sv-border)',
      }}
    >
      <div data-tauri-drag-region className="h-12 px-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <h1
            className="m-0 text-[0.9375rem] truncate"
            style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
          >
            {session.title}
          </h1>

          {session.workspace ? (
            <button
              type="button"
              onClick={onRevealWorkspace}
              className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[11px] sv-mono cursor-pointer truncate max-w-[220px]"
              style={{
                backgroundColor: 'var(--sv-surface)',
                borderColor: 'var(--sv-border)',
                color: 'var(--sv-ink-muted)',
              }}
              title={`在文件管理器定位 ${session.workspace}`}
            >
              <FolderOpen size={11} aria-hidden="true" />
              <span className="truncate">{session.workspace}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onPickWorkspace}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[11px] cursor-pointer"
              style={{
                backgroundColor: 'var(--sv-surface)',
                borderColor: 'var(--sv-border)',
                color: 'var(--sv-ink-muted)',
              }}
            >
              纯对话 · 绑定目录
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="toggle-luminous-lens"
            aria-pressed={lensOpen}
            onClick={onToggleLens}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs cursor-pointer transition-colors"
            style={{
              backgroundColor: lensOpen ? 'var(--sv-amber-wash)' : 'var(--sv-surface)',
              borderColor: lensOpen ? 'var(--sv-amber-border)' : 'var(--sv-border)',
              color: lensOpen ? 'var(--sv-amber-ink)' : 'var(--sv-ink-muted)',
              fontWeight: lensOpen ? 600 : 400,
            }}
          >
            <Eye size={13} aria-hidden="true" />
            <span className="sv-tabular">
              {lensOpen ? `明窗透视中 · 上下文 ${usagePct}%` : `上下文 ${usagePct}%`}
            </span>
            <kbd className="sv-mono text-[11px]" style={{ opacity: 0.75 }}>
              ⌘.
            </kbd>
          </button>

          <button
            type="button"
            data-testid="open-command-palette"
            className="sv-btn text-xs"
            onClick={onOpenCommandPalette}
            aria-label="打开命令面板 (⌘K)"
          >
            <Command size={12} aria-hidden="true" />
            <span className="sv-mono text-[11px]">K</span>
          </button>
        </div>
      </div>

      {/* 4-beat inline loop strip appears cleanly when Luminous Lens is active */}
      {lensOpen && (
        <div
          className="px-5 py-1.5 border-t flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{
            borderColor: 'var(--sv-border)',
            backgroundColor: 'var(--sv-surface)',
          }}
        >
          <ol className="m-0 p-0 list-none flex flex-wrap items-center gap-1.5" aria-label="4 拍循环轨迹">
            {FOUR_BEATS.map((item, idx) => {
              const active = item.stages.includes(beat.stage);
              return (
                <li key={item.id} className="inline-flex items-center gap-1.5">
                  <span
                    className="px-2 py-0.5 rounded-[4px] transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--sv-amber-wash)' : 'transparent',
                      border: `1px solid ${active ? 'var(--sv-amber-border)' : 'transparent'}`,
                      color: active ? 'var(--sv-amber-ink)' : 'var(--sv-ink-muted)',
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    {item.label}
                  </span>
                  {idx < FOUR_BEATS.length - 1 && (
                    <span aria-hidden="true" style={{ color: 'var(--sv-ink-subtle)' }}>
                      →
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          <span className="sv-mono sv-tabular text-[11px] truncate" style={{ color: 'var(--sv-ink-muted)' }}>
            {beat.headline}
          </span>
        </div>
      )}
    </header>
  );
}
