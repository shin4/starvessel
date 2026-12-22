import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, ChevronRight, ChevronUp, CornerDownLeft, Plus } from 'lucide-react';
import { modelLabel, type CoreClient, type ModelOptions, type ModelTarget, type SessionEntry, type SessionSummary } from '../core/client';
import { providerName, suggestedModels } from '../core/models';
import { classifyClientError } from '../core/stream-reducer';
import { useT } from '../i18n';

interface Props {
  client: CoreClient;
  session: SessionSummary;
  entries: SessionEntry[];
  open: boolean;
  locked: boolean;
  saving: boolean;
  settingsOpen: boolean;
  onSettings: (provider: string) => void;
  onOpen: (open: boolean) => void;
  onSelect: (target: ModelTarget | null) => Promise<void>;
}

export function ModelPicker({ client, session, entries, open, locked, saving, settingsOpen, onSettings, onOpen, onSelect }: Props) {
  const t = useT().composer.model;
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [options, setOptions] = useState<ModelOptions>();
  const [provider, setProvider] = useState(session.provider ?? '');
  const [custom, setCustom] = useState<string | null>(null);
  const [key, setKey] = useState<'loading' | 'ready' | 'missing' | 'unknown'>('loading');
  const [error, setError] = useState('');
  const label = modelLabel(session) || t.select;
  const visible = open && !locked;
  const selected = options?.providers.find((p) => p.id === provider);
  const current = session.provider === provider ? session.model : '';
  const defaults = options?.default;
  const models = new Set(visible ? [
    current,
    defaults?.provider === provider ? defaults.model : '',
    ...suggestedModels(provider),
    ...entries.flatMap((e) => e.type === 'user' && e.provider === provider && e.model ? [e.model] : []),
  ] : []);
  models.delete('');

  useEffect(() => {
    if (!visible) {
      setCustom(null);
      setOptions(undefined);
      return;
    }
    if (settingsOpen) return;
    let live = true;
    setError('');
    void client.listModelOptions().then((data) => {
      if (!live) return;
      setOptions(data);
      setProvider((prev) => data.providers.some((p) => p.id === prev) ? prev
        : data.providers.find((p) => p.id === data.default.provider)?.id ?? data.providers[0]?.id ?? '');
    }).catch(() => { if (live) setError(t.loadError); });
    return () => { live = false; };
  }, [client, visible, settingsOpen, t.loadError]);

  useEffect(() => {
    if (!visible || settingsOpen || !selected) return;
    let live = true;
    setKey('loading');
    void client.host.keychain.status(selected.id).then((status) => {
      if (live) setKey(status.configured ? 'ready' : 'missing');
    }).catch(() => { if (live) setKey('unknown'); });
    return () => { live = false; };
  }, [client, selected, settingsOpen, visible]);

  useEffect(() => {
    if (!visible || settingsOpen) return;
    const dismiss = (event: Event) => {
      const node = event.target as Node;
      if (!saving && !panel.current?.contains(node) && !trigger.current?.contains(node)) onOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [visible, settingsOpen, saving, onOpen]);

  useEffect(() => {
    if (!visible || settingsOpen) return;
    const node = panel.current;
    (node?.querySelector<HTMLElement>('input') ?? node?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? node)?.focus();
  }, [visible, options, settingsOpen]);

  const close = () => {
    onOpen(false);
    if (!trigger.current?.disabled) trigger.current?.focus();
    else requestAnimationFrame(() => trigger.current?.focus());
  };
  const select = async (target: ModelTarget | null) => {
    setError('');
    try {
      await onSelect(target);
      close();
    } catch (err) {
      setError(classifyClientError(err, t.failure).message);
    }
  };
  const navigate = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    const element = e.target as HTMLElement;
    if (e.key === 'Escape' && !saving) {
      e.preventDefault();
      if (custom === null) close();
      else {
        setCustom(null);
        panel.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
      }
    }
    if (element.tagName === 'INPUT') {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (custom?.trim() && !saving && key === 'ready') void select({ provider, model: custom.trim() });
      }
      return;
    }
    const column = element.closest('[data-column]');
    if (!column || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const selector = e.key === 'ArrowLeft' ? '[aria-pressed="true"]' : '[data-column="models"] :is(button:enabled,input)';
      panel.current?.querySelector<HTMLElement>(selector)?.focus();
    } else {
      const rows = Array.from(column.querySelectorAll<HTMLElement>('button:enabled'));
      const next = rows.indexOf(element) + (e.key === 'ArrowDown' ? 1 : -1);
      rows[(next + rows.length) % rows.length]?.focus();
    }
  };

  return (
    <>
      <button ref={trigger} data-testid="model-trigger" type="button" className="sv-btn sv-model-trigger"
        onKeyDown={(event) => {
          if (visible && event.key === 'Escape') {
            event.stopPropagation();
            close();
          }
        }}
        title={locked ? t.locked : label} aria-label={t.title + ' · ' + label}
        aria-expanded={visible} aria-haspopup="dialog" disabled={locked || saving}
        onClick={() => { setProvider(session.provider ?? ''); onOpen(!visible); }}>
        <span className="sv-mono truncate">{label}</span>
        {visible ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>
      {visible && (
        <div ref={panel} tabIndex={-1} role="dialog" aria-label={t.title} data-testid="model-picker"
          className="sv-model-picker" onKeyDown={navigate} aria-busy={saving}>
          <div className="sv-model-edge">
            <strong className="text-sm font-semibold">{t.title}</strong>
            <span>{t.scope}</span>
          </div>
          {!options && !error && <p role="status">{t.loading}</p>}
          {options && (
            <div className="sv-model-grid">
              <div data-column="providers">
                <div className="sv-model-caption">{t.provider}</div>
                {options.providers.map(({ id }) => (
                  <button key={id} type="button" disabled={saving} aria-pressed={id === provider}
                    title={id} onClick={() => {
                      if (id !== provider) {
                        setKey('loading');
                        setProvider(id);
                        setCustom(null);
                        setError('');
                      }
                    }}>
                    <span className="truncate">{providerName(id)}</span>
                    {provider === id && <ChevronRight size={14} />}
                  </button>
                ))}
              </div>
              <div data-column="models">
                <div className="sv-model-caption">{t.id}</div>
                {[...models].map((model) => (
                  <button key={model} type="button" title={model} disabled={saving || key !== 'ready'}
                    className="sv-mono" aria-current={current === model}
                    onClick={() => void select({ provider, model })}>
                    <span className="truncate">{model}</span>
                    {current === model ? <Check size={14} /> : <CornerDownLeft className="sv-model-return" size={13} />}
                  </button>
                ))}
                {custom === null ? (
                  <button type="button" disabled={saving} onClick={() => setCustom('')}>
                    <Plus size={14} />{t.enter}
                  </button>
                ) : (
                  <div className="p-1">
                    <input autoFocus aria-label={t.enter} placeholder={t.id} value={custom}
                      disabled={saving} className="sv-input-line sv-mono w-full" onChange={(e) => setCustom(e.target.value)} />
                    <div className="flex gap-2 justify-end mt-2">
                      <button type="button" className="sv-btn" disabled={saving} onClick={() => setCustom(null)}>{t.cancel}</button>
                      <button type="button" className="sv-btn sv-btn-ink" disabled={saving || key !== 'ready' || !custom.trim()}
                        onClick={() => void select({ provider, model: custom.trim() })}>{t.apply}</button>
                    </div>
                  </div>
                )}
                {selected && <div className="sv-model-caption break-all">{selected.host}</div>}
                {key !== 'ready' && <p role="status">{t[key]}</p>}
              </div>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="sv-model-edge">
            <span className="truncate" title={label}>{saving ? t.saving : t.current}　<span className="sv-mono">{label}</span></span>
            {defaults && <button type="button" className="sv-link" disabled={saving}
              title={defaults.provider + ' / ' + defaults.model} onClick={() => void select(null)}>{t.reset}</button>}
            <button type="button" className="sv-link" disabled={saving} onClick={() => onSettings(provider)}>{t.manage}</button>
          </div>
        </div>
      )}
    </>
  );
}
