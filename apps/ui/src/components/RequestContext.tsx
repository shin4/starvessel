import { ArrowUpRight, ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';
import { formatTokenDelta } from '../core/stream-reducer';
import { useT } from '../i18n';
import { formatTokensCompact, splitContextWindow } from './context-ruler';
import { revealDetails } from './RequestTrace';
import type { RequestContents, Round } from './request-history';

function Buckets({ contents, onRevealPath }: { contents: RequestContents; onRevealPath?: (path: string) => void }) {
  const { loopStage: t, common } = useT();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const largest = Math.max(1, ...contents.buckets.map(b => b.tokens));
  return (
    <div className="sv-buckets sv-scroll" data-testid="swiss-context-ledger">
      {contents.buckets.map(({ key, tokens, delta, lines }) => {
        const expanded = lines.length > 0 && Boolean(open[key]);
        const Chevron = expanded ? ChevronUp : ChevronDown;
        return (
          <div key={key}>
            <button type="button" className="sv-bucket" data-testid={'ctx-bucket-' + key}
              aria-expanded={lines.length ? expanded : undefined} disabled={!lines.length}
              onClick={() => setOpen(prev => ({ ...prev, [key]: !prev[key] }))}>
              <span>{common.buckets[key]}</span>
              <span aria-hidden="true">{tokens > 0 && <i style={{ width: (tokens / largest) * 100 + '%' }} />}</span>
              <span className="sv-num">{delta !== 0 && formatTokenDelta(delta)}</span>
              <span className="sv-num">{formatTokensCompact(tokens)}</span>
              {lines.length > 0 ? <Chevron size={12} aria-hidden="true" /> : <span />}
            </button>
            {expanded && (
              <ul ref={revealDetails} className="sv-bucket-lines" data-testid={'ctx-bucket-detail-' + key}>
                {lines.map(({ text, path }, i) => (
                  <li key={i}>
                    <span>{text}</span>
                    {path && onRevealPath && (
                      <button type="button" className="sv-link sv-step-jump" title={t.revealFile(path)}
                        aria-label={t.revealFile(path)} onClick={() => onRevealPath(path)}>
                        <ArrowUpRight size={13} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                ))}
                {key === 'rules_and_notes' && contents.midSessionNotes && <li>{t.midSessionTailNote}</li>}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface Props {
  n: number;
  round?: Round;
  contents?: RequestContents;
  onRevealPath?: (path: string) => void;
  onRevealJsonl?: () => void;
}

/** What one request held. Usage describes one input, never the sum of overlapping requests. */
export function RequestContext({ n, round, contents, onRevealPath, onRevealJsonl }: Props) {
  const { loopStage: t, porthole } = useT();
  const meter = round?.meter;
  const shares = meter && splitContextWindow({ ...meter, buckets: [], turnDeltas: [] });
  const limited = Boolean(meter?.limitTokens);
  return (
    <section className="sv-context" data-testid="request-context" aria-label={n > 0 ? t.requestContext(n) : t.contextWindowAria}>
      {round && <div className="sv-context-head">
        <span>{t.requestContext(n)}</span>
        {meter && <span className="sv-num" title={t.estimate}>
          <strong>{formatTokensCompact(meter.totalTokens)}</strong>
          {!round.assistant && <small> {t.estimated}</small>}
          {limited && ' / ' + formatTokensCompact(meter.limitTokens)}
        </span>}
      </div>}
      {round && !meter && <p>{t.noContext}</p>}
      {shares && meter && <>
        {limited && <div className="sv-gauge" data-testid="cache-tape-strip" role="img"
          aria-label={meter.cacheKnown ? t.tapeAria(shares.usedPct, shares.cachePct) : t.usedPct(shares.usedPct)}>
          {!meter.cacheKnown ? <i style={{ insetInlineStart: shares.cachedLimitPct + shares.freshLimitPct + '%' }} /> : <>
            {shares.cachedLimitPct > 0 && <span className="sv-hatch" data-testid="tape-cached-seg" style={{ width: shares.cachedLimitPct + '%' }} />}
            {shares.freshLimitPct > 0 && <span data-kind="new" data-testid="tape-new-seg" style={{ width: shares.freshLimitPct + '%' }} />}
          </>}
        </div>}
        <div className="sv-context-legend" data-testid="context-legend">
          {meter.cacheKnown ? <>
            <span><i className="sv-hatch" aria-hidden="true" />{t.reused} <b className="sv-num">{formatTokensCompact(shares.cachedTokens)}</b></span>
            <span><i data-kind="new" aria-hidden="true" />{t.fresh} <b className="sv-num">{formatTokensCompact(shares.freshTokens)}</b></span>
          </> : <span>{round?.assistant ? t.cacheUnreported : t.cachePending}</span>}
          {limited && <span>{t.windowUsed} <b className="sv-num">{shares.usedPct}%</b></span>}
        </div>
      </>}
      {contents && <Buckets contents={contents} onRevealPath={onRevealPath} />}
      {onRevealJsonl && <div className="sv-lens-foot">
        <button type="button" className="sv-link" data-strong="true" onClick={onRevealJsonl}>{porthole.openJsonl}</button>
      </div>}
    </section>
  );
}
