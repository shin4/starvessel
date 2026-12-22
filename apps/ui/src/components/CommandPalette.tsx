import { useEffect, useRef, useState } from 'react';
import type { ResolvedTheme } from '../hooks/useTheme';
import { useDialogLightDismiss } from '../hooks/useDialogLightDismiss';
import { useT } from '../i18n';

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
  portholeOpen: boolean;
  spikeOpen: boolean;
  onToggleTheme: () => void;
  onTogglePorthole: () => void;
  onToggleSpike: () => void;
  onCreateWorkspaceSession: () => void;
  onCreateChatSession: () => void;
  onSwitchModel?: () => void;
  onForkCurrent: () => void;
  onOpenRules: () => void;
  onOpenSettings: () => void;
}

/**
 * Native <dialog> command palette (`⌘K` / `Ctrl+K`):
 * - Uses native `showModal()` (inert backdrop, focus trap, Esc, focus return).
 * - Uses `closedby="any"` + pointerdown/pointerup outside-click fallback for Safari.
 * - Single-line search input uses IME-safe Enter check (`isComposing || keyCode === 229`).
 */
export function CommandPalette({
  open,
  onClose,
  resolvedTheme,
  portholeOpen,
  spikeOpen,
  onToggleTheme,
  onTogglePorthole,
  onToggleSpike,
  onCreateWorkspaceSession,
  onCreateChatSession,
  onSwitchModel,
  onForkCurrent,
  onOpenRules,
  onOpenSettings,
}: CommandPaletteProps) {
  const t = useT().commandPalette;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [query, setQuery] = useState('');

  const actions: CommandPaletteAction[] = [
    {
      id: 'toggle-porthole',
      label: portholeOpen ? t.closePorthole : t.openPorthole,
      shortcut: '⌘.',
      group: t.groups.view,
      run: onTogglePorthole,
    },
    {
      id: 'toggle-theme',
      label: resolvedTheme === 'dark' ? t.toLightTheme : t.toDarkTheme,
      group: t.groups.appearance,
      run: onToggleTheme,
    },
    {
      id: 'toggle-spike',
      label: spikeOpen ? t.closeSpike : t.openSpike,
      group: t.groups.verify,
      run: onToggleSpike,
    },
    {
      id: 'new-workspace',
      label: t.newWorkspace,
      group: t.groups.session,
      run: onCreateWorkspaceSession,
    },
    {
      id: 'new-chat',
      label: t.newChat,
      group: t.groups.session,
      run: onCreateChatSession,
    },
    {
      id: 'fork',
      label: t.fork,
      shortcut: '⌘⇧F',
      group: t.groups.session,
      run: onForkCurrent,
    },
    {
      id: 'open-rules',
      label: t.openRules,
      shortcut: '⌘⇧R',
      group: t.groups.rules,
      run: onOpenRules,
    },
    {
      id: 'open-settings',
      label: t.openSettings,
      shortcut: '⌘,',
      group: t.groups.settings,
      run: onOpenSettings,
    },
  ];

  if (onSwitchModel) {
    actions.push({ id: 'switch-model', label: t.switchModel, group: t.groups.session, run: onSwitchModel });
  }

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
          {t.title}
        </h1>
        <label htmlFor="sv-cmd-input" className="sv-sr-only">
          {t.searchLabel}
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
          placeholder={t.placeholder}
          className="sv-bare-input flex-1 min-w-0 text-[15px]"
          style={{ color: 'var(--sv-ink)' }}
        />
        <button type="button" className="sv-link sv-mono text-[11.5px]" onClick={onClose}>
          Esc
        </button>
      </div>

      <div className="max-h-[360px] overflow-y-auto pb-2">
        {filtered.length === 0 ? (
          <p className="sv-empty px-4">{t.empty}</p>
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
