import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { providerName } from '../core/models';
import { X } from 'lucide-react';
import type { CoreClient, KeychainStatus, PeerInfo } from '../core/client';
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

interface ProviderPreset {
  id: string;
  /** `null` = a localized label resolved at render time. */
  label: string | null;
  defaultHost: string;
  wireLabel: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: 'local-magpie', label: null, defaultHost: '127.0.0.1:3425', wireLabel: 'openai_chat / anthropic' },
  { id: 'deepseek', label: 'DeepSeek', defaultHost: 'api.deepseek.com', wireLabel: 'openai_chat' },
  { id: 'anthropic', label: 'Anthropic Claude', defaultHost: 'api.anthropic.com', wireLabel: 'anthropic_messages' },
  { id: 'openai', label: 'OpenAI', defaultHost: 'api.openai.com', wireLabel: 'openai_responses' },
  { id: 'google', label: 'Google Gemini', defaultHost: 'generativelanguage.googleapis.com', wireLabel: 'google_genai' },
];

/**
 * Validates `allowedHost` matching Rust `host_keychain_set` (host or host:port, no scheme/path/userinfo).
 */
export function isValidAllowedHost(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\s/?#@]/.test(trimmed) || trimmed.includes('://')) {
    return false;
  }
  try {
    const parsed = new URL(`https://${trimmed}`);
    return parsed.hostname.length > 0 && parsed.pathname === '/' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/**
 * Settings as a full page (`⌘,` / rail button), still a native modal <dialog> so Esc and focus stay native:
 * - Manages BYOK API keys strictly via `host.keychain.status/set/delete` (ZERO `keychain.get()`).
 * - Enforces `allowedHost` binding and clears plaintext input immediately on save/close.
 * - Surfaces Direction-B external peers (`listPeers`) and 3-state theme selector.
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
  const t = useT().settings;
  const { preference: localePreference, setPreference: setLocalePreference } = useLocale();
  const providerLabel = (preset: ProviderPreset) => preset.label ?? t.localMagpie;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useDialogLightDismiss(dialogRef);

  const [presets, setPresets] = useState(PROVIDER_PRESETS);
  const [selectedProvider, setSelectedProvider] = useState<string>(PROVIDER_PRESETS[0].id);
  const [statuses, setStatuses] = useState<Record<string, KeychainStatus>>({});
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [allowedHostInput, setAllowedHostInput] = useState(PROVIDER_PRESETS[0].defaultHost);
  const [hostError, setHostError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const request = useRef(0);
  const [loading, setLoading] = useState(true);
  const refreshData = useCallback(async () => {
    const token = ++request.current;
    setLoading(true);
    const options = await client.listModelOptions().catch(() => null);
    if (token !== request.current) return;
    const next = new Map(PROVIDER_PRESETS.map((p) => [p.id, p]));
    for (const { id, host, wire } of options?.providers ?? []) {
      next.set(id, { id, label: id === 'local-magpie' ? null : providerName(id), defaultHost: host, wireLabel: wire });
    }
    const providers = [...next.values()];
    setPresets(providers);
    const preset = next.get(initialProvider ?? selectedProvider) ?? providers[0];
    setSelectedProvider(preset.id);
    setAllowedHostInput(preset.defaultHost);
    setLoading(false);
    const [statusEntries, peerList] = await Promise.all([
      Promise.all(
        providers.map(async (p) => {
          try {
            const st = await client.host.keychain.status(p.id);
            return [p.id, st] as const;
          } catch {
            return [p.id, { configured: false }] as const;
          }
        }),
      ),
      client.listPeers().catch(() => [] as PeerInfo[]),
    ]);
    if (token !== request.current) return;
    setStatuses(Object.fromEntries(statusEntries));
    setPeers(peerList);
  }, [client, initialProvider, selectedProvider]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setApiKeyInput('');
      setHostError(null);
      dialog.showModal();
      void refreshData();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, refreshData]);

  const handleSelectProvider = (providerId: string) => {
    setSelectedProvider(providerId);
    const preset = presets.find((p) => p.id === providerId);
    setAllowedHostInput(preset?.defaultHost ?? '');
    setApiKeyInput('');
    setHostError(null);
  };

  const handleSaveKey = async (e: FormEvent) => {
    e.preventDefault();
    const key = apiKeyInput.trim();
    const host = allowedHostInput.trim();
    if (!key) return;
    if (!isValidAllowedHost(host)) {
      setHostError(t.hostInvalid);
      return;
    }
    setHostError(null);
    setSaving(true);
    try {
      await client.host.keychain.set(selectedProvider, key, host);
      setApiKeyInput(''); // Immediately clear plaintext from React memory
      const updated = await client.host.keychain.status(selectedProvider);
      setStatuses((prev) => ({ ...prev, [selectedProvider]: updated }));
      onNotify(t.saved(host));
    } catch (err: unknown) {
      setHostError(err instanceof Error ? err.message : t.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteKey = async (providerId: string) => {
    await client.host.keychain.delete(providerId);
    setStatuses((prev) => ({ ...prev, [providerId]: { configured: false } }));
    onNotify(t.cleared(providerId));
  };

  const activePreset = presets.find((p) => p.id === selectedProvider) ?? PROVIDER_PRESETS[0];
  const activeStatus = statuses[selectedProvider];
  const hasForbiddenGet = 'get' in client.host.keychain;

  const sections = [
    { id: 'sv-settings-keys', num: '01', label: t.keysTitle },
    { id: 'sv-settings-peers', num: '02', label: t.peersTitle },
    { id: 'sv-settings-theme', num: '03', label: t.themeTitle },
    { id: 'sv-settings-language', num: '04', label: t.languageTitle },
  ];

  return (
    <dialog
      ref={dialogRef}
      data-testid="settings-dialog"
      className="sv-dialog sv-page"
      aria-labelledby="sv-settings-title"
      closedby="any"
      onClose={() => {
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
                        disabled={loading || saving}
                        data-testid={`provider-btn-${preset.id}`}
                        data-selected={isSelected ? 'true' : 'false'}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectProvider(preset.id)}
                        className="sv-set-row"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          {isSelected && <span className="sv-mark" data-kind="ink" aria-hidden="true" />}
                          <span className="truncate" style={{ fontWeight: isSelected ? 600 : 400 }}>
                            {providerLabel(preset)}
                          </span>
                        </span>
                        <span className="sv-mono truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                          {preset.wireLabel}
                        </span>
                        <span className="sv-mono truncate" style={{ color: st?.configured ? 'var(--sv-ink)' : 'var(--sv-ink-muted)' }}>
                          {st?.hint ?? preset.defaultHost}
                        </span>
                        <span className="text-right" style={{ color: st?.configured ? 'var(--sv-ink)' : 'var(--sv-ink-subtle)', fontWeight: isSelected ? 600 : 400 }}>
                          {isSelected ? t.editing : st?.configured ? t.configured : t.notConfigured}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <form onSubmit={(e) => void handleSaveKey(e)} className="sv-set-form">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                    <div className="sv-form">
                      <label htmlFor="sv-keychain-apikey" style={{ paddingBlockStart: 0 }}>
                        {t.apiKeyLabel(providerLabel(activePreset))}
                      </label>
                      <input
                        id="sv-keychain-apikey"
                        disabled={loading || saving}
                        data-testid="keychain-apikey-input"
                        type="password"
                        autoComplete="off"
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                        placeholder={t.apiKeyPlaceholder}
                        className="sv-input-line sv-mono"
                      />
                    </div>
                    <div className="sv-form">
                      <label htmlFor="sv-keychain-host" style={{ paddingBlockStart: 0 }}>
                        {t.hostLabel}
                      </label>
                      <input
                        id="sv-keychain-host"
                        disabled={loading || saving}
                        data-testid="keychain-host-input"
                        type="text"
                        value={allowedHostInput}
                        aria-invalid={hostError ? true : undefined}
                        onChange={(e) => {
                          setAllowedHostInput(e.target.value);
                          setHostError(null);
                        }}
                        placeholder={t.hostPlaceholder}
                        className="sv-input-line sv-mono"
                      />
                    </div>
                  </div>

                  {hostError && (
                    <p className="sv-zone-alert" role="alert" style={{ marginBlockStart: 12 }}>
                      {hostError}
                    </p>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-4">
                    {activeStatus?.configured && (
                      <button
                        type="button"
                        disabled={loading || saving}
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
                      disabled={loading || saving || !apiKeyInput.trim() || !allowedHostInput.trim()}
                    >
                      {t.saveKey}
                    </button>
                  </div>
                </form>
              </div>
            </section>

            {/* Section 2: Direction-B external peers */}
            <section id="sv-settings-peers" className="sv-set-sec" aria-label={t.peersAria}>
              <div>
                <h2 className="sv-set-title">{t.peersTitle}</h2>
                <p className="sv-set-note">{t.peersNote}</p>
              </div>
              <div className="sv-peer-list">
                {peers.length === 0 ? (
                  <p className="sv-empty" style={{ paddingBlock: 12 }}>
                    {t.peersEmpty}
                  </p>
                ) : (
                  peers.map((peer) => (
                    <div key={peer.id} className="flex items-center justify-between gap-3 min-h-[40px] text-[13.5px]">
                      <span className="truncate" style={{ fontWeight: 600 }}>
                        {peer.name}
                      </span>
                      <span style={{ color: peer.available ? 'var(--sv-ink)' : 'var(--sv-ink-subtle)' }}>
                        {peer.available ? t.peerReady : t.peerMissing}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Section 3: theme */}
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

            {/* Section 4: language — language names stay in their own language in every locale */}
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
