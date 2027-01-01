import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { CoreClient } from '../core/client';
import { useDialogLightDismiss } from '../hooks/useDialogLightDismiss';
import type { ThemePreference } from '../hooks/useTheme';
import { useLocale, useT } from '../i18n';
import { ProviderSettings } from './ProviderSettings';

export interface SettingsDialogProps {
  open: boolean;
  initialProvider?: string;
  onClose: () => void;
  client: CoreClient;
  themePreference: ThemePreference;
  onSetTheme: (pref: ThemePreference) => void;
  onNotify: (msg: string) => void;
  macOverlay?: boolean;
}

type Section = 'keys' | 'display';

/**
 * Settings as a full page (`⌘,` / rail button), still a native modal <dialog> so Esc and focus stay native.
 * It keeps the desk's skeleton: the same 224px rail with the same macOS traffic-light clearance, and the
 * way back sits at the top of that rail.
 */
export function SettingsDialog({
  open,
  initialProvider,
  onClose,
  client,
  themePreference,
  onSetTheme,
  onNotify,
  macOverlay = false,
}: SettingsDialogProps) {
  const t = useT().settings;
  const { preference: localePreference, setPreference: setLocalePreference } = useLocale();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  useDialogLightDismiss(dialogRef);
  const [section, setSection] = useState<Section>('keys');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setSection('keys');
      dialog.showModal();
      // Start on the title: WebKit would otherwise ring the back button on every open, mouse included.
      titleRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const hasForbiddenGet = 'get' in client.host.keychain;
  const sections = [
    { id: 'keys', num: '01', label: t.keysTitle },
    { id: 'display', num: '02', label: t.displayTitle },
  ] as const;

  return (
    <dialog
      ref={dialogRef}
      data-testid="settings-dialog"
      className="sv-dialog sv-page"
      aria-labelledby="sv-settings-title"
      closedby="any"
      onClose={() => {
        if (dialogRef.current?.open) return;
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="sv-set-rail">
        {macOverlay && (
          <div data-tauri-drag-region data-testid="settings-traffic-light-clearance" className="sv-set-lights" aria-hidden="true" />
        )}
        <div data-tauri-drag-region className="sv-set-back">
          <button
            type="button"
            data-testid="settings-back-btn"
            className="sv-btn sv-btn-line"
            aria-keyshortcuts="Escape"
            onClick={onClose}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            {t.back}
            <kbd aria-hidden="true">Esc</kbd>
          </button>
        </div>
        <nav aria-label={t.navAria}>
          {sections.map(({ id, num, label }) => (
            <button
              key={id}
              type="button"
              data-testid={`settings-section-${id}`}
              aria-current={section === id ? 'page' : undefined}
              onClick={() => setSection(id)}
            >
              <span className="sv-num">{num}</span>
              {label}
            </button>
          ))}
        </nav>
        <p className="sv-set-pledge">
          {t.pledge}
          <br />
          {t.configPathBefore}<span className="sv-mono">~/.starvessel/</span>{t.configPathAfter}
        </p>
      </div>

      <div className="sv-set-main">
        <div data-tauri-drag-region className="sv-set-head">
          <h1 ref={titleRef} id="sv-settings-title" tabIndex={-1}>{t.title}</h1>
        </div>

        <div className="sv-scroll">
          <section hidden={section !== 'keys'} aria-labelledby="sv-settings-keys">
            <h2 id="sv-settings-keys" className="sv-set-title">{t.keysTitle}</h2>
            <p className="sv-set-note" style={hasForbiddenGet ? { color: 'var(--sv-amber-ink)', fontWeight: 600 } : undefined}>
              {hasForbiddenGet ? t.forbiddenGet : t.keysNote}
            </p>
            <ProviderSettings open={open} initialProvider={initialProvider} client={client} onNotify={onNotify} />
          </section>

          <section hidden={section !== 'display'} aria-labelledby="sv-settings-display">
            <h2 id="sv-settings-display" className="sv-set-title">{t.displayTitle}</h2>
            <div className="sv-set-options">
              <div>
                <h3>{t.themeTitle}</h3>
                <div role="group" aria-label={t.themeAria} className="sv-seg">
                  {(
                    [
                      { value: 'light', label: t.themeLight },
                      { value: 'dark', label: t.themeDark },
                      { value: 'system', label: t.themeSystem },
                    ] as const
                  ).map(({ value, label }) => (
                    <button
                      key={value}
                      type="button"
                      data-testid={`settings-theme-${value}`}
                      className="sv-seg-btn sv-seg-btn-lg"
                      aria-pressed={themePreference === value}
                      onClick={() => onSetTheme(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {/* Language names stay in their own language in every locale */}
              <div>
                <div>
                  <h3>{t.languageTitle}</h3>
                  <p className="sv-set-note">{t.languageNote}</p>
                </div>
                <div role="group" aria-label={t.languageAria} className="sv-seg">
                  {(
                    [
                      { value: 'zh', label: '中文' },
                      { value: 'en', label: 'English' },
                      { value: 'system', label: t.languageSystem },
                    ] as const
                  ).map(({ value, label }) => (
                    <button
                      key={value}
                      type="button"
                      data-testid={`settings-locale-${value}`}
                      className="sv-seg-btn sv-seg-btn-lg"
                      aria-pressed={localePreference === value}
                      onClick={() => setLocalePreference(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </dialog>
  );
}
