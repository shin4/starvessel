import { ArrowUpRight, ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { formatTokenDelta } from '../core/stream-reducer';
import { useT } from '../i18n';
import { BUCKET_SPEC, extractContextFilePath, formatTokensCompact, splitContextWindow } from './context-ruler';
import type { RequestSnapshot } from './request-history';
import { revealDetails } from './RequestTrace';

interface ContextProps {
  context: RequestSnapshot;
  hasMidSessionNotes?: boolean;
  onRevealPath?: (path: string) => void;
}

export function ContextBreakdown({ context, hasMidSessionNotes, onRevealPath }: ContextProps) {
  const { loopStage: t, common } = useT();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  return (
    <div className="sv-ledger" data-testid="swiss-context-ledger">
      {BUCKET_SPEC.map(key => {
        const bucket = context.buckets.find(b => b.key === key);
        const tokens = bucket?.tokens ?? 0;
        const count = bucket?.detailCount;
        const expandable = Boolean(bucket?.preview.length);
        const expanded = expandable && Boolean(open[key]);
        return (
          <div key={key}>
            <button type="button" data-testid={'ctx-bucket-' + key} data-empty={!tokens}
              aria-expanded={expandable ? expanded : undefined} disabled={!expandable}
              onClick={() => setOpen(prev => ({ ...prev, [key]: !prev[key] }))} className="sv-ledger-row">
              <span className="inline-flex items-center gap-1 min-w-0">
                <span className="truncate">{common.buckets[key]}</span>
                {count ? <span className="sv-num font-normal">({count})</span> : null}
                {expandable && (expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />)}
              </span>
              <span className="sv-num">{tokens ? Math.max(1, Math.round(tokens * 100 / context.totalTokens)) + '%' : ''}</span>
              <span className="sv-num sv-ledger-tokens">{formatTokensCompact(tokens)}</span>
            </button>
            {expanded && (
              <ul ref={revealDetails} data-testid={'ctx-bucket-detail-' + key} className="sv-ledger-drill m-0 list-none">
                {bucket?.preview.map((line, i) => {
                  const path = key === 'files_and_tools'
                    ? context.filePaths ? context.filePaths[i] : extractContextFilePath(line) : null;
                  return (
                    <li key={i} className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0">{line}</span>
                      {path && onRevealPath && (
                        <button type="button" className="sv-link sv-step-jump" title={t.revealFile(path)}
                          aria-label={t.revealFile(path)} onClick={() => onRevealPath(path)}>
                          <ArrowUpRight size={13} aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  );
                })}
                {key === 'rules_and_notes' && hasMidSessionNotes && <li className="pt-1">{t.midSessionTailNote}</li>}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface Props extends ContextProps {
  cacheKnown: boolean;
  pending: boolean;
  requestNumber?: number;
}

/** Usage describes one input, never the sum of overlapping requests. */
export function RequestContext({ context, cacheKnown, pending, requestNumber, ...rest }: Props) {
  const { loopStage: t } = useT();
  const [open, setOpen] = useState(false);
  const shares = splitContextWindow(context);
  const delta = context.turnDeltas.reduce((sum, d) => sum + d.tokensDelta, 0);
  if (!context.totalTokens) return null;
  return (
    <section aria-label={t.contextWindowAria} className="sv-context" data-testid="request-context">
      <button type="button" className="sv-lens-toggle" aria-expanded={open}
        data-testid="toggle-context" onClick={() => setOpen(!open)}>
        <span>{requestNumber ? t.requestContext(requestNumber) : t.context}</span>
        <span className="sv-num">{formatTokensCompact(context.totalTokens)}
          {context.limitTokens > 0 && ' / ' + formatTokensCompact(shares.limit)}</span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {context.limitTokens > 0 && <div data-testid="cache-tape-strip" className="sv-tape" role="img"
        aria-label={cacheKnown ? t.tapeAria(shares.usedPct, shares.cachePct) : t.usedPct(shares.usedPct)}>
        {cacheKnown && shares.cachedLimitPct > 0 && (
          <div data-testid="tape-cached-seg" className="sv-hatch" style={{ width: shares.cachedLimitPct + '%' }} />
        )}
        {!cacheKnown ? (
          <div data-kind="used" style={{ width: shares.usedPct + '%' }} />
        ) : shares.freshLimitPct > 0 && (
          <div data-testid="tape-new-seg" data-kind="new" style={{ width: shares.freshLimitPct + '%' }} />
        )}
      </div>}
      <div className="sv-context-usage" title={t.estimate}>
        {context.limitTokens > 0 && <span>{t.usedPct(shares.usedPct)}</span>}
        <span data-testid="porthole-cache-chip">{cacheKnown ? t.cachedPct(shares.cachePct) : pending ? t.awaitUsage : t.noCache}</span>
      </div>
      {!!delta && !open && <p className="sv-context-delta" data-testid="context-summary">
        {t.delta(formatTokenDelta(delta))}{delta > 0 && context.mainSource && t.mainSource(context.mainSource)}
      </p>}

      {open && <div ref={revealDetails} data-testid="context-details">
        {cacheKnown && (
          <div className="flex items-center gap-3.5 pt-2 text-xs sv-num">
            <span className="inline-flex items-center gap-1.5">
              <span className="sv-swatch sv-hatch" aria-hidden="true" />
              {t.reusedAmount(formatTokensCompact(shares.cachedTokens))}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="sv-swatch" data-kind="new" aria-hidden="true" />
              {t.freshAmount(formatTokensCompact(shares.freshTokens))}
            </span>
          </div>
        )}
        <p className="sv-trace-note">{t.estimate}</p>
        {context.turnDeltas.length > 0 && (
          <div className="sv-context-changes" data-testid="request-deltas">
            <div className="flex justify-between font-semibold"><span>{t.compared}</span><span className="sv-num">{formatTokenDelta(delta)}</span></div>
            {context.turnDeltas.map(({ label, tokensDelta }, i) => (
              <div key={i} className="flex items-baseline justify-between gap-3">
                <span className="truncate" title={label}>{label}</span><span className="sv-num">{formatTokenDelta(tokensDelta)}</span>
              </div>
            ))}
          </div>
        )}
        <ContextBreakdown context={context} {...rest} />
      </div>}
    </section>
  );
}
