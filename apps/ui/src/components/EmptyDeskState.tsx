import { useEffect, useState } from 'react';
import { FolderOpen, KeyRound, MessageSquare, ShieldCheck } from 'lucide-react';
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
      <div className="w-full max-w-[640px] space-y-6">
        <div className="space-y-2">
          <div className="flex items-center gap-2.5">
            <span
              className="inline-flex items-center justify-center w-8 h-8 rounded-[4px] sv-mono text-sm"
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
            <div>
              <h2 className="m-0 text-lg" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                欢迎来到星舟明窗书桌
              </h2>
              <p className="m-0 text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
                100% 本地优先 BYOK · 明文 JSONL v1 会话树 · 透明 4 拍循环与 4 桶上下文
              </p>
            </div>
          </div>

          <p className="m-0 text-[0.9375rem] leading-[1.65]" style={{ color: 'var(--sv-ink-muted)' }}>
            当前本地 <code className="sv-mono text-[0.88em]">~/.starvessel/sessions/</code>{' '}
            还没有会话记录。选择一个代码目录开启工作台，或先从零权限纯对话开始。
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            data-testid="empty-open-workspace-btn"
            onClick={onCreateWorkspaceSession}
            className="sv-card p-4 text-left cursor-pointer transition-colors hover:border-[var(--sv-border-strong)] space-y-2"
          >
            <div className="flex items-center justify-between">
              <FolderOpen size={17} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
              <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                6 核工具
              </span>
            </div>
            <div className="text-sm" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              打开本地项目目录
            </div>
            <p className="m-0 text-xs leading-[1.55]" style={{ color: 'var(--sv-ink-muted)' }}>
              内置文件工具经 PathFacts 严守目录边界，支持单文件 Diff 与诚实一键撤回。
            </p>
          </button>

          <button
            type="button"
            data-testid="empty-new-chat-btn"
            onClick={onCreateChatSession}
            className="sv-card p-4 text-left cursor-pointer transition-colors hover:border-[var(--sv-border-strong)] space-y-2"
          >
            <div className="flex items-center justify-between">
              <MessageSquare size={17} aria-hidden="true" style={{ color: 'var(--sv-ink-muted)' }} />
              <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                零写入
              </span>
            </div>
            <div className="text-sm" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              开始纯对话
            </div>
            <p className="m-0 text-xs leading-[1.55]" style={{ color: 'var(--sv-ink-muted)' }}>
              不绑定磁盘目录、不暴露本地写与 exec 命令，适合梳理方案与阅读代码片段。
            </p>
          </button>

          <button
            type="button"
            data-testid="empty-configure-key-btn"
            onClick={onOpenSettings}
            className="sv-card p-4 text-left cursor-pointer transition-colors hover:border-[var(--sv-border-strong)] space-y-2"
          >
            <div className="flex items-center justify-between">
              <KeyRound size={17} aria-hidden="true" style={{ color: 'var(--sv-ok)' }} />
              <span
                className="sv-mono sv-tabular text-[11px]"
                style={{
                  color:
                    configuredCount && configuredCount > 0 ? 'var(--sv-ok)' : 'var(--sv-amber-ink)',
                }}
              >
                {configuredCount === null
                  ? '检查中'
                  : configuredCount > 0
                    ? `已配 ${configuredCount} 个`
                    : '未配置'}
              </span>
            </div>
            <div className="text-sm" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
              配置 BYOK 密钥
            </div>
            <p className="m-0 text-xs leading-[1.55]" style={{ color: 'var(--sv-ink-muted)' }}>
              写入系统钥匙串并绑定目标 Host（支持 DeepSeek / Claude / OpenAI / 本地 Magpie）。
            </p>
          </button>
        </div>

        <div
          className="px-3.5 py-2.5 rounded-[4px] border text-xs flex items-start gap-2"
          style={{
            backgroundColor: 'var(--sv-surface)',
            borderColor: 'var(--sv-border)',
            color: 'var(--sv-ink-muted)',
          }}
        >
          <ShieldCheck
            size={15}
            aria-hidden="true"
            className="shrink-0 mt-0.5"
            style={{ color: 'var(--sv-ink-subtle)' }}
          />
          <span>
            首启默认采用「每次问我 (Ask)」信任模式；随时可按 <kbd className="sv-mono">⌘.</kbd>{' '}
            展开明窗透视查看 4 桶上下文与缓存命中率，或按 <kbd className="sv-mono">⌘K</kbd>{' '}
            呼出全局命令面板。
          </span>
        </div>
      </div>
    </div>
  );
}
