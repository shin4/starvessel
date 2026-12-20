import { useEffect, useState } from 'react';
import type { CoreClient } from '../core/client';
import { StarVesselMark } from './StarVesselMark';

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

  const keyStatus =
    configuredCount === null ? '…' : configuredCount > 0 ? `已配 ${configuredCount}` : '未配置';
  const rows: { testId: string; title: string; desc: string; side: string; onClick: () => void }[] = [
    { testId: 'empty-open-workspace-btn', title: '打开项目', desc: '绑定本地目录读写', side: '', onClick: onCreateWorkspaceSession },
    { testId: 'empty-new-chat-btn', title: '纯对话', desc: '零目录权限', side: '', onClick: onCreateChatSession },
    { testId: 'empty-configure-key-btn', title: '配置密钥', desc: '系统钥匙串管理', side: keyStatus, onClick: onOpenSettings },
  ];

  return (
    <div data-testid="empty-desk-state" className="sv-scroll flex-1 min-h-0 flex items-center justify-center px-8 py-10">
      <div className="w-full max-w-[800px] grid grid-cols-[48px_minmax(0,1fr)]">
        <span aria-hidden="true" />
        <div className="flex flex-col">
          <StarVesselMark size={52} className="shrink-0 -ml-1" />
          <p className="m-0 mt-4 text-[13px]" style={{ color: 'var(--sv-ink-muted)', fontWeight: 600 }}>
            星舟
          </p>
          <h2 className="m-0 mt-1 text-[28px] leading-[1.3]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
            本地明窗工作台
          </h2>
          <p className="m-0 mt-2 text-[15px] leading-[1.7]" style={{ color: 'var(--sv-ink-muted)' }}>
            最容易理解的 Agent Harness。AI 和 Harness 是这么干活的。
          </p>

          <div className="mt-9 flex flex-col border-b" style={{ borderColor: 'var(--sv-border)' }}>
            {rows.map((row, i) => (
              <button
                key={row.testId}
                type="button"
                data-testid={row.testId}
                onClick={row.onClick}
                className="grid grid-cols-[132px_minmax(0,1fr)_auto] gap-3 items-center min-h-[56px] px-0 text-left bg-transparent border-0 border-t cursor-pointer hover:bg-[var(--sv-hover)]"
                style={{ borderColor: i === 0 ? 'var(--sv-ink)' : 'var(--sv-border)', color: 'var(--sv-ink)' }}
              >
                <span className="text-[15px]" style={{ fontWeight: 600 }}>
                  {row.title}
                </span>
                <span className="text-[13px]" style={{ color: 'var(--sv-ink-muted)' }}>
                  {row.desc}
                </span>
                <span className="sv-num text-xs" style={{ color: 'var(--sv-ink-muted)' }}>
                  {row.side}
                </span>
              </button>
            ))}
          </div>

          <p className="m-0 mt-5 text-xs leading-[1.7]" style={{ color: 'var(--sv-ink-subtle)' }}>
            零遥测 · 零云账号 · 零云同步。对话与代码只发往你配置的模型提供方。
          </p>
        </div>
      </div>
    </div>
  );
}
