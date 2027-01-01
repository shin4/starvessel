import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { providerName } from '../core/models';
import { inspectEndpoint } from '../core/provider-endpoint';
import { X } from 'lucide-react';
import type { CoreClient, KeychainStatus, ModelProvider } from '../core/client';
import { useDialogLightDismiss } from '../hooks/useDialogLightDismiss';
import type { ThemePreference } from '../hooks/useTheme';
import { useLocale, useT } from '../i18n';
import { StarVesselMark } from './StarVesselMark';

export interface SettingsDialogProps {
  open: boolean;
  initialProvider?: string;
  onClose: () => void;
  client: CoreClient;
  themePreference: ThemePreference;
  onSetTheme: (pref: ThemePreference) => void;
  onNotify: (msg: string) => void;
}

/**
 * Settings as a full page (`⌘,` / rail button), still a native modal <dialog> so Esc and focus stay native:
 * - Manages BYOK API keys strictly via `host.keychain.status/set/delete` (ZERO `keychain.get()`).
 * - Enforces `allowedHost` binding and clears plaintext input immediately on save/close.
 */
export function SettingsDialog({
  open,
  initialProvider,
  onClose,
  client,
  themePreference,
  onSetTheme,
  onNotify,
}: SettingsDialogProps) {
  const { settings: t, composer: { model } } = useT();
  const { preference: localePreference, setPreference: setLocalePreference } = useLocale();
  const providerLabel = (id: string) => id === 'local-magpie' ? t.localMagpie : providerName(id);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useDialogLightDismiss(dialogRef);

  const [presets, setPresets] = useState<ModelProvider[]>([]);
  const [selectedProvider, setSelectedProvider] = useState('');
  const [statuses, setStatuses] = useState<Record<string, KeychainStatus>>({});
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [allowLan, setAllowLan] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const request = useRef(0);
  const [loading, setLoading] = useState(true);
  const unavailable = loading || saving || !selectedProvider;
  const refreshData = useCallback(async () => {
    const token = ++request.current;
    setSaveError(null);
    setLoading(true);
    const options = await client.listModelOptions().catch(() => null);
    if (token !== request.current) return;
    const providers = options?.providers ?? [];
    const preferred = initialProvider ?? selectedProvider;
    const preset = providers.find((p) => p.id === preferred)
      ?? providers.find((p) => p.id === options?.default.provider) ?? providers[0];
    setPresets(providers);
    setSelectedProvider(preset?.id ?? '');
    setBaseUrl(preset?.base_url ?? '');
    setAllowLan(preset?.allow_insecure_lan_http ?? false);
    setStatuses({});
    setLoading(false);
    const statusEntries = await Promise.all(
      providers.map(async (p) => {
        try {
          const st = await client.host.keychain.status(p.id);
          return [p.id, st] as const;
        } catch {
          return [p.id, { configured: false }] as const;
        }
      }),
    );
    if (token !== request.current) return;
    setStatuses((prev) => ({ ...Object.fromEntries(statusEntries), ...prev }));
  }, [client, initialProvider, selectedProvider]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setApiKeyInput('');
      dialog.showModal();
      void refreshData();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, refreshData]);

  const handleSelectProvider = (providerId: string) => {
    setSaveError(null);
    setSelectedProvider(providerId);
    const preset = presets.find((p) => p.id === providerId);
    setBaseUrl(preset?.base_url ?? '');
    setAllowLan(preset?.allow_insecure_lan_http ?? false);
    setApiKeyInput('');
  };

  const activeProvider = presets.find((p) => p.id === selectedProvider);
  const endpoint = inspectEndpoint(baseUrl);
  const endpointChanged = activeProvider && (baseUrl.trim() !== activeProvider.base_url
    || allowLan !== activeProvider.allow_insecure_lan_http);
  const valid = endpoint && endpoint.mode !== 'blocked';
  const canSave = !unavailable && valid && (endpointChanged || apiKeyInput.trim().length > 0);
  const httpNote = !endpoint ? t.invalidUrl : endpoint.mode === 'https' ? t.httpsNote
    : endpoint.mode === 'local' ? t.localNote : endpoint.mode === 'blocked' ? t.blockedNote
    : t.lanHttpNote(endpoint.host);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    // Native close() hides the dialog before its close event clears React state.
    if (!open || !dialogRef.current?.open || !canSave || !activeProvider) return;
    const token = request.current;
    const key = apiKeyInput.trim();
    setSaveError(null);
    setSaving(true);
    let endpointSaved = false;
    try {
      if (endpointChanged) {
        const saved = await client.setProviderEndpoint(activeProvider, endpoint.baseUrl, allowLan);
        if (token !== request.current || !dialogRef.current?.open) return;
        endpointSaved = true;
        setPresets((prev) => prev.map((p) => p.id === saved.id ? saved : p));
        setBaseUrl(saved.base_url);
      }
      if (!key) {
        onNotify(t.endpointSaved(providerLabel(activeProvider.id)));
        return;
      }
      await client.host.keychain.set(activeProvider.id, key, endpoint.binding);
      setApiKeyInput('');
      const updated = await client.host.keychain.status(activeProvider.id).catch(() => ({ configured: true }));
      if (token !== request.current) return;
      setStatuses((prev) => ({ ...prev, [activeProvider.id]: updated }));
      onNotify(t.saved(endpoint.binding));
    } catch {
      if (token === request.current) {
        setSaveError(endpointSaved ? t.keyFailed : endpointChanged ? t.endpointFailed : t.saveFailed);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteKey = async (providerId: string) => {
    if (!open || !dialogRef.current?.open || unavailable) return;
    await client.host.keychain.delete(providerId);
    setApiKeyInput('');
    setStatuses((prev) => ({ ...prev, [providerId]: { configured: false } }));
    onNotify(t.cleared(providerId));
  };

  const activeStatus = statuses[selectedProvider];
  const hasForbiddenGet = 'get' in client.host.keychain;

  const sections = [
    { id: 'sv-settings-keys', num: '01', label: t.keysTitle },
    { id: 'sv-settings-theme', num: '02', label: t.themeTitle },
    { id: 'sv-settings-language', num: '03', label: t.languageTitle },
  ];

  return (
    <dialog
      ref={dialogRef}
      data-testid="settings-dialog"
      className="sv-dialog sv-page"
      aria-labelledby="sv-settings-title"
      closedby="any"
      onCancel={() => setApiKeyInput('')}
      onClose={() => {
        if (dialogRef.current?.open) return;
        request.current++;
        if (dialogRef.current) dialogRef.current.returnValue = '';
        setApiKeyInput('');
        onClose();
      }}
    >
      <div
        data-tauri-drag-region
        className="h-12 shrink-0 px-5 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div className="flex items-center gap-2">
          <StarVesselMark size={19} className="shrink-0" />
          <h1 id="sv-settings-title" className="m-0 text-[15px]" style={{ fontWeight: 600 }}>
            {t.title}
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <span className="sv-label" style={{ letterSpacing: 0 }}>
            {t.escHint}
          </span>
          <button type="button" className="sv-btn sv-btn-ghost sv-btn-icon" aria-label={t.close} onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 grid grid-cols-[232px_minmax(0,1fr)] max-[880px]:grid-cols-1">
        <nav
          aria-label={t.navAria}
          className="px-4 py-6 border-r flex flex-col justify-between max-[880px]:hidden"
          style={{ borderColor: 'var(--sv-border)' }}
        >
          <ol className="sv-rows m-0 p-0 list-none" style={{ borderBlockStart: '1px solid var(--sv-ink)' }}>
            {sections.map((sec, i) => (
              <li key={sec.id} style={i === 0 ? { borderBlockStart: 0 } : undefined}>
                <button
                  type="button"
                  className="w-full h-9 grid grid-cols-[28px_minmax(0,1fr)] items-center text-left bg-transparent border-0 p-0 cursor-pointer text-[14px] hover:bg-[var(--sv-hover)]"
                  style={{ color: 'var(--sv-ink)' }}
                  onClick={() => document.getElementById(sec.id)?.scrollIntoView({ block: 'start' })}
                >
                  <span className="sv-num text-[11.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                    {sec.num}
                  </span>
                  {sec.label}
                </button>
              </li>
            ))}
          </ol>
          <p className="m-0 text-[11.5px] leading-[1.6]" style={{ color: 'var(--sv-ink-subtle)' }}>
            {t.pledge}
            <br />
            {t.configPathBefore}<span className="sv-mono">~/.starvessel/</span>{t.configPathAfter}
          </p>
        </nav>

        <div className="sv-scroll min-h-0 px-12 py-7 max-[880px]:px-6">
          <div className="max-w-[940px] flex flex-col gap-10">
            {/* Section 1: BYOK keychain (status / set / delete ONLY — zero get()) */}
            <section id="sv-settings-keys" className="sv-set-sec" aria-label={t.keysAria}>
              <div>
                <h2 className="sv-set-title">{t.keysTitle}</h2>
                <p className="sv-set-note" style={hasForbiddenGet ? { color: 'var(--sv-amber-ink)', fontWeight: 600 } : undefined}>
                  {hasForbiddenGet ? t.forbiddenGet : t.keysNote}
                </p>
              </div>

              <div className="min-w-0">
                <div className="sv-set-table">
                  <div className="sv-set-row sv-set-head">
                    <span>{t.colProvider}</span>
                    <span>{t.colProtocol}</span>
                    <span>{t.colHostKey}</span>
                    <span className="text-right">{t.colAction}</span>
                  </div>
                  {presets.map((preset) => {
                    const st = statuses[preset.id];
                    const isSelected = preset.id === selectedProvider;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={unavailable}
                        data-testid={`provider-btn-${preset.id}`}
                        data-selected={isSelected ? 'true' : 'false'}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectProvider(preset.id)}
                        className="sv-set-row"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          {isSelected && <span className="sv-mark" data-kind="ink" aria-hidden="true" />}
                          <span className="truncate" style={{ fontWeight: isSelected ? 600 : 400 }}>
                            {providerLabel(preset.id)}
                          </span>
                        </span>
                        <span className="sv-mono truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                          {preset.wire}
                        </span>
                        <span title={preset.host} className="sv-mono truncate" style={{ color: st?.configured ? 'var(--sv-ink)' : 'var(--sv-ink-muted)' }}>
                          {preset.host}{st?.hint && <span className="ml-2">{st.hint}</span>}
                        </span>
                        <span className="text-right" style={{ color: st?.configured ? 'var(--sv-ink)' : 'var(--sv-ink-subtle)', fontWeight: isSelected ? 600 : 400 }}>
                          {isSelected ? t.editing : st?.configured ? t.configured : t.notConfigured}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {!loading && !selectedProvider && <p role="alert">{model.loadError}</p>}
                <form onSubmit={(e) => void handleSave(e)} className="sv-set-form">
                  <div className="sv-form">
                    <label htmlFor="sv-base-url" style={{ paddingBlockStart: 0 }}>
                      {t.baseUrlLabel(providerLabel(selectedProvider))}
                    </label>
                    <input
                      id="sv-base-url"
                      data-testid="provider-base-url"
                      type="text"
                      inputMode="url"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      className="sv-input-line sv-mono"
                      disabled={unavailable}
                      value={baseUrl}
                      aria-invalid={!loading && !valid}
                      aria-describedby="sv-lan-http-note"
                      onChange={(e) => {
                        const next = inspectEndpoint(e.target.value);
                        if (next?.host !== endpoint?.host || next?.mode !== endpoint?.mode) {
                          setAllowLan(false);
                          setApiKeyInput('');
                        }
                        setBaseUrl(e.target.value);
                        setSaveError(null);
                      }}
                    />
                  </div>
                  <div className="mt-3">
                    <label className="inline-flex items-center gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        style={{ accentColor: 'var(--sv-ink)' }}
                        aria-describedby="sv-lan-http-note"
                        checked={allowLan}
                        disabled={unavailable || endpoint?.mode !== 'lan'}
                        onChange={(e) => {
                          setAllowLan(e.target.checked);
                          setSaveError(null);
                        }}
                      />
                      {t.lanHttp}
                    </label>
                    <p className="sv-set-note [overflow-wrap:anywhere]" id="sv-lan-http-note" aria-live="polite">
                      {activeProvider && httpNote}
                    </p>
                  </div>
                  <div className="sv-form mt-1">
                    <label htmlFor="sv-keychain-apikey">
                      {t.apiKeyLabel(providerLabel(selectedProvider))}
                    </label>
                    <input
                      id="sv-keychain-apikey"
                      disabled={unavailable}
                      data-testid="keychain-apikey-input"
                      type="password"
                      autoComplete="off"
                      value={open ? apiKeyInput : ''}
                      onChange={(e) => {
                        setApiKeyInput(e.target.value);
                        setSaveError(null);
                      }}
                      placeholder={t.apiKeyPlaceholder}
                      className="sv-input-line sv-mono"
                    />
                    {valid && <p className="sv-set-note [overflow-wrap:anywhere]">{t.bindingNote(endpoint.binding)}</p>}
                  </div>

                  {saveError && <p className="sv-zone-alert mt-3" role="alert">{saveError}</p>}
                  <div className="flex items-center justify-end gap-2 pt-4">
                    {activeStatus?.configured && (
                      <button
                        type="button"
                        disabled={unavailable}
                        data-testid="keychain-delete-btn"
                        className="sv-btn sv-btn-ghost"
                        onClick={() => void handleDeleteKey(selectedProvider)}
                      >
                        {t.clearKey}
                      </button>
                    )}
                    <button
                      type="submit"
                      data-testid="keychain-save-btn"
                      className="sv-btn sv-btn-ink"
                      disabled={!canSave}
                    >
                      {t.saveSettings}
                    </button>
                  </div>
                </form>
              </div>
            </section>

            {/* Section 2: theme */}
            <section id="sv-settings-theme" className="sv-set-sec" aria-label={t.themeAria}>
              <div>
                <h2 className="sv-set-title">{t.themeTitle}</h2>
              </div>
              <div>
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
            </section>

            {/* Section 3: language — language names stay in their own language in every locale */}
            <section id="sv-settings-language" className="sv-set-sec" aria-label={t.languageAria}>
              <div>
                <h2 className="sv-set-title">{t.languageTitle}</h2>
                <p className="sv-set-note">{t.languageNote}</p>
              </div>
              <div>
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
            </section>
          </div>
        </div>
      </div>
    </dialog>
  );
}
