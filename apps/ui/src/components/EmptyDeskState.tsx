import { useEffect, useState } from 'react';
import type { CoreClient } from '../core/client';
import { useT } from '../i18n';
import { StarVesselMark } from './StarVesselMark';

export interface EmptyDeskStateProps {
  client: CoreClient;
  settingsOpen?: boolean;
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
  settingsOpen,
  onCreateWorkspaceSession,
  onCreateChatSession,
  onOpenSettings,
}: EmptyDeskStateProps) {
  const messages = useT();
  const t = messages.emptyDesk;
  const [configuredCount, setConfiguredCount] = useState<number | null>(null);

  useEffect(() => {
    if (settingsOpen) return;
    let alive = true;
    void client.listModelOptions().then(({ providers }) =>
      Promise.all(providers.map(({ id }) => client.host.keychain.status(id))),
    ).then((results) => {
      if (alive) setConfiguredCount(results.filter((s) => s.configured).length);
    }).catch(() => { if (alive) setConfiguredCount(-1); });
    return () => {
      alive = false;
    };
  }, [client, settingsOpen]);

  const keyStatus =
    configuredCount === null ? '…' : configuredCount < 0 ? '' : configuredCount > 0 ? t.keyConfigured(configuredCount) : t.keyMissing;
  const rows: { testId: string; title: string; desc: string; side: string; onClick: () => void }[] = [
    { testId: 'empty-open-workspace-btn', title: t.openProject, desc: t.openProjectDesc, side: '', onClick: onCreateWorkspaceSession },
    { testId: 'empty-new-chat-btn', title: t.chat, desc: t.chatDesc, side: '', onClick: onCreateChatSession },
    { testId: 'empty-configure-key-btn', title: t.configureKey, desc: t.configureKeyDesc, side: keyStatus, onClick: onOpenSettings },
  ];

  return (
    <div data-testid="empty-desk-state" className="sv-scroll flex-1 min-h-0 flex items-center justify-center px-8 py-10">
      <div className="w-full max-w-[800px] grid grid-cols-[48px_minmax(0,1fr)]">
        <span aria-hidden="true" />
        <div className="flex flex-col">
          <StarVesselMark size={52} className="shrink-0 -ml-1" />
          <p className="m-0 mt-4 text-[13px]" style={{ color: 'var(--sv-ink-muted)', fontWeight: 600 }}>
            {messages.common.productName}
          </p>
          <h2 className="m-0 mt-1 text-[28px] leading-[1.3]" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
            {t.headline}
          </h2>
          <p className="m-0 mt-2 text-[15px] leading-[1.7]" style={{ color: 'var(--sv-ink-muted)' }}>
            {t.tagline}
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
            {t.pledge}
          </p>
        </div>
      </div>
    </div>
  );
}
