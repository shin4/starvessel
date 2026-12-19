import { useEffect, useState } from 'react';
import { FolderOpen, KeyRound, MessageSquare } from 'lucide-react';
import type { CoreClient } from '../core/client';

export interface EmptyDeskStateProps {
  client: CoreClient;
  onCreateWorkspaceSession: () => void;
  onCreateChatSession: () => void;
  onOpenSettings: () => void;
}

/**
 * Calm, editorial Day-1 onboarding canvas shown when `~/.starvessel/` has zero sessions yet
 * (`listSessions() === []`). Guides users to open a local workspace, start pure chat,
 * or configure their BYOK API key safely in system keychain.
 */
export function EmptyDeskState({
  client,
  onCreateWorkspaceSession,
  onCreateChatSession,
  onOpenSettings,
}: EmptyDeskStateProps) {
  const [configuredCount, setConfiguredCount] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all(
      ['deepseek', 'anthropic', 'openai', 'google', 'local-magpie'].map((p) =>
        client.host.keychain
          .status(p)
          .then((s) => s.configured)
          .catch(() => false),
      ),
    ).then((results) => {
      if (alive) {
        setConfiguredCount(results.filter(Boolean).length);
      }
    });
    return () => {
      alive = false;
    };
  }, [client]);

  return (
    <div
      data-testid="empty-desk-state"
      className="sv-scroll flex-1 min-h-0 flex items-center justify-center px-6 py-10"
    >
      <div className="w-full max-w-[580px] space-y-7">
        <div className="flex items-center gap-3">
          <span
            className="inline-flex items-center justify-center w-8 h-8 rounded-[3px] sv-mono text-sm shrink-0"
            style={{
              backgroundColor: 'var(--sv-ink)',
              color: 'var(--sv-bg)',
              fontWeight: 600,
            }}
            aria-hidden="true"
          >
            ◎
          </span>
          <div className="space-y-0.5">
            <h2 className="m-0 text-base leading-tight" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              星舟
            </h2>
            <p className="m-0 text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
              本地明窗工作台
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            data-testid="empty-open-workspace-btn"
            onClick={onCreateWorkspaceSession}
            className="sv-card p-4 text-left cursor-pointer transition-colors hover:border-[var(--sv-border-strong)] space-y-2.5"
          >
            <FolderOpen size={16} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
            <div className="space-y-1">
              <div className="text-sm" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                打开项目
              </div>
              <p className="m-0 text-xs" style={{ color: 'var(--sv-ink-muted)' }}>
                绑定本地目录读写
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="empty-new-chat-btn"
            onClick={onCreateChatSession}
            className="sv-card p-4 text-left cursor-pointer transition-colors hover:border-[var(--sv-border-strong)] space-y-2.5"
          >
            <MessageSquare size={16} aria-hidden="true" style={{ color: 'var(--sv-ink-muted)' }} />
            <div className="space-y-1">
              <div className="text-sm" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                纯对话
              </div>
              <p className="m-0 text-xs" style={{ color: 'var(--sv-ink-muted)' }}>
                零目录权限
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="empty-configure-key-btn"
            onClick={onOpenSettings}
            className="sv-card p-4 text-left cursor-pointer transition-colors hover:border-[var(--sv-border-strong)] space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <KeyRound size={16} aria-hidden="true" style={{ color: 'var(--sv-ok)' }} />
              <span
                className="sv-mono sv-tabular text-[11px]"
                style={{
                  color:
                    configuredCount && configuredCount > 0 ? 'var(--sv-ok)' : 'var(--sv-amber-ink)',
                }}
              >
                {configuredCount === null
                  ? '…'
                  : configuredCount > 0
                    ? `已配 ${configuredCount}`
                    : '未配置'}
              </span>
            </div>
            <div className="space-y-1">
              <div className="text-sm" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                配置密钥
              </div>
              <p className="m-0 text-xs" style={{ color: 'var(--sv-ink-muted)' }}>
                系统钥匙串管理
              </p>
            </div>
          </button>
        </div>
      </div>
    </div>
  );
}
