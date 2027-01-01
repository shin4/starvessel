import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { CoreClient, KeychainStatus, ModelProvider } from '../core/client';
import { providerName } from '../core/models';
import { inspectEndpoint } from '../core/provider-endpoint';
import { useT } from '../i18n';

export interface ProviderSettingsProps {
  /** Whether the settings page is open. Plaintext input never outlives it. */
  open: boolean;
  initialProvider?: string;
  client: CoreClient;
  onNotify: (msg: string) => void;
}

/**
 * Provider list beside the selected provider's editor, so a selection always shows its form.
 * - Manages BYOK API keys strictly via `host.keychain.status/set/delete` (ZERO `keychain.get()`).
 * - Enforces `allowedHost` binding and clears plaintext input on provider change, save and close.
 */
export function ProviderSettings({ open, initialProvider, client, onNotify }: ProviderSettingsProps) {
  const { settings: t, composer: { model } } = useT();
  const providerLabel = (id: string) => id === 'local-magpie' ? t.localMagpie : providerName(id);

  const [presets, setPresets] = useState<ModelProvider[]>([]);
  const [selectedProvider, setSelectedProvider] = useState('');
  const [statuses, setStatuses] = useState<Record<string, KeychainStatus>>({});
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [allowLan, setAllowLan] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const request = useRef(0);
  const wasOpen = useRef(false);
  const unavailable = loading || saving || !selectedProvider;
  // Native close() hides the dialog before its close event clears React state.
  const dialogOpen = () => rootRef.current?.closest('dialog')?.open ?? false;

  const selectPreset = (preset: ModelProvider | undefined) => {
    setSelectedProvider(preset?.id ?? '');
    setBaseUrl(preset?.base_url ?? '');
    setAllowLan(preset?.allow_insecure_lan_http ?? false);
    setApiKeyInput('');
    setSaveError(null);
  };

  const refreshData = useCallback(async () => {
    const token = ++request.current;
    setSaveError(null);
    setLoading(true);
    const options = await client.listModelOptions().catch(() => null);
    if (token !== request.current) return;
    const providers = options?.providers ?? [];
    const preferred = initialProvider ?? selectedProvider;
    setPresets(providers);
    selectPreset(providers.find((p) => p.id === preferred)
      ?? providers.find((p) => p.id === options?.default.provider) ?? providers[0]);
    setStatuses({});
    setLoading(false);
    const entries = await Promise.all(providers.map(async (p) =>
      [p.id, await client.host.keychain.status(p.id).catch(() => ({ configured: false }))] as const));
    if (token !== request.current) return;
    setStatuses((prev) => ({ ...Object.fromEntries(entries), ...prev }));
  }, [client, initialProvider, selectedProvider]);

  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    setApiKeyInput('');
    if (open) void refreshData();
    else request.current++;
  }, [open, refreshData]);

  const active = presets.find((p) => p.id === selectedProvider);
  const activeStatus = statuses[selectedProvider];
  const endpoint = inspectEndpoint(baseUrl);
  const endpointChanged = active && (baseUrl.trim() !== active.base_url
    || allowLan !== active.allow_insecure_lan_http);
  const valid = endpoint && endpoint.mode !== 'blocked';
  const canSave = !unavailable && valid && (endpointChanged || apiKeyInput.trim().length > 0);
  const httpNote = !endpoint ? t.invalidUrl : endpoint.mode === 'https' ? t.httpsNote
    : endpoint.mode === 'local' ? t.localNote : endpoint.mode === 'blocked' ? t.blockedNote
    : t.lanHttpNote(endpoint.host);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!open || !dialogOpen() || !canSave || !active) return;
    const token = request.current;
    const key = apiKeyInput.trim();
    setSaveError(null);
    setSaving(true);
    let endpointSaved = false;
    try {
      if (endpointChanged) {
        const saved = await client.setProviderEndpoint(active, endpoint.baseUrl, allowLan);
        if (token !== request.current || !dialogOpen()) return;
        endpointSaved = true;
        setPresets((prev) => prev.map((p) => p.id === saved.id ? saved : p));
        setBaseUrl(saved.base_url);
      }
      if (!key) {
        onNotify(t.endpointSaved(providerLabel(active.id)));
        return;
      }
      await client.host.keychain.set(active.id, key, endpoint.binding);
      setApiKeyInput('');
      const updated = await client.host.keychain.status(active.id).catch(() => ({ configured: true }));
      if (token !== request.current) return;
      setStatuses((prev) => ({ ...prev, [active.id]: updated }));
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
    if (!open || !dialogOpen() || unavailable) return;
    await client.host.keychain.delete(providerId);
    setApiKeyInput('');
    setStatuses((prev) => ({ ...prev, [providerId]: { configured: false } }));
    onNotify(t.cleared(providerId));
  };

  return (
    <div ref={rootRef} className="sv-set-split">
      <div role="group" aria-label={t.providersAria} className="sv-set-providers">
        {presets.map((preset) => {
          const status = statuses[preset.id];
          const selected = preset.id === selectedProvider;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={unavailable}
              data-testid={`provider-btn-${preset.id}`}
              data-selected={selected ? 'true' : 'false'}
              aria-pressed={selected}
              onClick={() => selectPreset(preset)}
            >
              <span className="truncate">{providerLabel(preset.id)}</span>
              <span data-configured={status?.configured ? 'true' : 'false'}>
                {status?.configured ? t.configured : t.notConfigured}
              </span>
              <small className="sv-mono" title={preset.host}>
                <span className="truncate">{preset.host}</span>
                {status?.hint && <span>{status.hint}</span>}
              </small>
            </button>
          );
        })}
      </div>

      {!loading && !selectedProvider && <p role="alert" className="m-0 text-[13px]">{model.loadError}</p>}
      <form
        onSubmit={(e) => void handleSave(e)}
        className="sv-form sv-set-form"
        aria-labelledby="sv-provider-name"
        hidden={!loading && !selectedProvider}
      >
        <div className="flex items-baseline justify-between gap-3 mb-2">
          <h3 id="sv-provider-name" className="m-0 text-[15px] truncate">{active && providerLabel(active.id)}</h3>
          <span className="sv-mono shrink-0 text-[11.5px]" style={{ color: 'var(--sv-ink-muted)' }}>{active?.wire}</span>
        </div>

        <label htmlFor="sv-base-url">{t.baseUrl}</label>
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
        <div className="mt-3 mb-2">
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
          <p className="sv-set-note" id="sv-lan-http-note" aria-live="polite">{active && httpNote}</p>
        </div>

        <label htmlFor="sv-keychain-apikey">{t.apiKey}</label>
        <input
          id="sv-keychain-apikey"
          data-testid="keychain-apikey-input"
          type="password"
          autoComplete="off"
          className="sv-input-line sv-mono"
          disabled={unavailable}
          value={open ? apiKeyInput : ''}
          placeholder={activeStatus?.configured ? t.keyReplace : t.keyEnter}
          onChange={(e) => {
            setApiKeyInput(e.target.value);
            setSaveError(null);
          }}
        />
        {valid && <p className="sv-set-note">{t.bindingNote(endpoint.binding)}</p>}

        {saveError && <p className="sv-zone-alert mt-3" role="alert">{saveError}</p>}
        <div className="flex items-center gap-2 pt-5">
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
          <button type="submit" data-testid="keychain-save-btn" className="sv-btn sv-btn-ink ml-auto" disabled={!canSave}>
            {t.saveSettings}
          </button>
        </div>
      </form>
    </div>
  );
}
