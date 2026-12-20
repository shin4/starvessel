import { useEffect, useState } from 'react';
import { Activity, KeyRound, Keyboard, Play, ShieldCheck, Square, X } from 'lucide-react';
import type { CoreClient, KeychainStatus } from '../core/client';
import type { FpsStats } from '../hooks/useFpsMeter';
import type { ImeTelemetryEvent } from '../hooks/useImeTextarea';
import { useT } from '../i18n';
import { MarkdownBlocks } from './MarkdownBlocks';

export interface M0SpikePanelProps {
  client: CoreClient;
  fpsStats: FpsStats;
  isStreamingStress: boolean;
  onStartStress: () => void;
  onStopStress: () => void;
  isComposing: boolean;
  imeTelemetry: ImeTelemetryEvent[];
  onToggleSimComposing: () => void;
  onTriggerHighImpactConfirm: () => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function M0SpikePanel({
  client,
  fpsStats,
  isStreamingStress,
  onStartStress,
  onStopStress,
  isComposing,
  imeTelemetry,
  onToggleSimComposing,
  onTriggerHighImpactConfirm,
  onClose,
  onNotify,
}: M0SpikePanelProps) {
  const t = useT().m0Spike;
  const [keyStatus, setKeyStatus] = useState<KeychainStatus | null>(null);
  const hasGetMethod = 'get' in client.host.keychain;

  useEffect(() => {
    void client.host.keychain
      .status('deepseek')
      .then(setKeyStatus)
      .catch(() => setKeyStatus({ configured: false }));
  }, [client]);

  const handleSaveDemoKey = async () => {
    await client.host.keychain.set('deepseek', 'sk-demo-0000-8842', 'api.deepseek.com');
    const updated = await client.host.keychain.status('deepseek');
    setKeyStatus(updated);
    onNotify(t.demoKeySaved);
  };

  return (
    <section
      data-testid="m0-spike-panel"
      aria-label={t.aria}
      className="shrink-0 border-b px-8 py-3 max-h-[42vh] sv-scroll"
      style={{ borderColor: 'var(--sv-border)' }}
    >
      <div className="max-w-[800px] mx-auto space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs" style={{ fontWeight: 600, color: 'var(--sv-ink)' }}>
              {t.title}
            </span>
            <span className="sv-mono text-[11px]" style={{ color: 'var(--sv-ink-subtle)' }}>
              {t.clientLine(client.mode)}
            </span>
          </div>
          <button type="button" className="sv-btn sv-btn-ghost sv-btn-icon" aria-label={t.close} onClick={onClose}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {/* Card 1: 200 tok/s Streaming Markdown + FPS Meter */}
          <div className="sv-block p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs" style={{ fontWeight: 600 }}>
                <Activity size={13} aria-hidden="true" style={{ color: 'var(--sv-ink-muted)' }} />
                {t.fpsTitle}
              </span>
              <span
                data-testid="fps-readout"
                className="sv-num text-xs"
                style={{ color: fpsStats.fps >= 55 ? 'var(--sv-ink)' : 'var(--sv-amber-ink)', fontWeight: 600 }}
              >
                {fpsStats.paused ? t.fpsPaused : `${fpsStats.fps} FPS · p95 ${fpsStats.p95FrameMs}ms`}
              </span>
            </div>
            <p className="m-0 text-[11px]" style={{ color: 'var(--sv-ink-muted)' }}>
              {t.fpsNoteBefore}<code className="sv-mono">content-visibility: auto</code>{t.fpsNoteAfter}
            </p>
            <div className="flex items-center gap-2">
              {isStreamingStress ? (
                <button type="button" className="sv-btn sv-btn-line text-xs" onClick={onStopStress}>
                  <Square size={12} aria-hidden="true" />
                  {t.stopStress}
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="start-stress-btn"
                  className="sv-btn sv-btn-ink text-xs"
                  onClick={onStartStress}
                >
                  <Play size={12} aria-hidden="true" />
                  {t.startStress}
                </button>
              )}
            </div>
          </div>

          {/* Card 2: CJK IME & 40px Downgrade Bar Telemetry */}
          <div className="sv-block p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs" style={{ fontWeight: 600 }}>
                <Keyboard size={13} aria-hidden="true" style={{ color: 'var(--sv-ink-muted)' }} />
                {t.imeTitle}
              </span>
              <span
                data-testid="spike-ime-state"
                className="sv-mono text-[11px]"
                style={{ color: isComposing ? 'var(--sv-amber-ink)' : 'var(--sv-ink-muted)' }}
              >
                {isComposing ? 'isComposing = true' : 'isComposing = false'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="sim-ime-toggle"
                className="sv-btn sv-btn-line text-xs"
                onClick={onToggleSimComposing}
              >
                {isComposing ? t.endSimulation : t.startSimulation}
              </button>
              <button type="button" className="sv-btn sv-btn-line text-xs" onClick={onTriggerHighImpactConfirm}>
                {t.triggerConfigConfirm}
              </button>
            </div>
            <div className="sv-mono text-[11px] max-h-14 overflow-y-auto space-y-0.5" style={{ color: 'var(--sv-ink-subtle)' }}>
              {imeTelemetry.length === 0 ? (
                <span>{t.imeEmpty}</span>
              ) : (
                imeTelemetry.slice(0, 3).map((ev) => (
                  <div key={ev.id} className="truncate sv-tabular">
                    [{ev.timeStamp}ms] {ev.detail}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Card 3: Strict CSP Remote Image & sv-asset:// Scope */}
          <div className="sv-block p-3 space-y-1.5 md:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs" style={{ fontWeight: 600 }}>
                <ShieldCheck size={13} aria-hidden="true" style={{ color: 'var(--sv-ink-muted)' }} />
                {t.cspTitle}
              </span>
              <span className="inline-flex items-center gap-1.5 sv-mono text-[11px] flex-wrap" style={{ color: 'var(--sv-ink-subtle)' }}>
                <KeyRound size={11} aria-hidden="true" />
                <span>
                  keychain.get: {hasGetMethod ? t.getExposed : t.getRemoved} ·{' '}
                  {keyStatus?.configured ? keyStatus.hint : t.keyNotConfigured}
                </span>
                <button
                  type="button"
                  className="sv-link underline underline-offset-2 whitespace-nowrap shrink-0"
                  data-strong="true"
                  onClick={() => void handleSaveDemoKey()}
                >
                  {t.testWrite}
                </button>
              </span>
            </div>
            <div className="text-xs">
              <MarkdownBlocks text={t.cspSample} client={client} onNotify={onNotify} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
