import type { FixtureCoreClient } from '../core/fixture-client';
import { useFpsMeter } from '../hooks/useFpsMeter';
import { useT } from '../i18n';
import { MarkdownBlocks } from './MarkdownBlocks';

// Browser fixtures only. Never exercise the desktop keychain from a diagnostic.
export function M0SpikePanel({ client, sessionId }: { client: FixtureCoreClient; sessionId: string }) {
  const t = useT().m0Spike;
  const fps = useFpsMeter(true);
  if (!t) return null;
  return (
    <section data-testid="m0-spike-panel" aria-label={t.title} className="shrink-0 border-b px-8 py-3 max-h-[42vh] sv-scroll">
      <div className="flex items-center gap-3">
        <button
          type="button"
          data-testid="start-stress-btn"
          className="sv-btn sv-btn-ink"
          onClick={() => client.fixture.startStreamStress(sessionId)}
        >
          {t.startStress}
        </button>
        <span data-testid="fps-readout" className="sv-num text-xs">{fps.fps} FPS · p95 {fps.p95FrameMs}ms</span>
      </div>
      <MarkdownBlocks text={t.cspSample} client={client} />
    </section>
  );
}
