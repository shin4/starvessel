import type { ConfirmRequest, ContextSnapshot, LoopBeat } from '../core/client';
import { useT } from '../i18n';
import {
  beatNames,
  deriveBeatMarks,
  formatTokensCompact,
  rulerScaleMarks,
  splitBucketsByCache,
  usedPercent,
} from './context-ruler';

export interface ContextGaugeProps {
  context: ContextSnapshot;
  beat: LoopBeat;
  isRunning: boolean;
  pendingConfirm: ConfirmRequest | null;
  onOpenLens: () => void;
}

/**
 * The collapsed Luminous Lens: a 156px rail holding one vertical context ruler
 * (hatch = reused cache, solid = computed this turn, empty = headroom), the four
 * bucket sizes and the live loop beat. Static; ⌘. or a click opens the Lens.
 */
export function ContextGauge({ context, beat, isRunning, pendingConfirm, onOpenLens }: ContextGaugeProps) {
  const t = useT().gauge;
  const limit = Math.max(1, context.limitTokens);
  const buckets = splitBucketsByCache(context);
  const marks = rulerScaleMarks(limit);
  const beatMarks = deriveBeatMarks(beat, context, isRunning, pendingConfirm);
  const cachePct =
    context.totalTokens > 0 ? Math.min(100, Math.max(0, Math.round(context.cacheHitRatio * 100))) : 0;
  const cachedShare = (Math.min(context.cachedTokens, context.totalTokens) / limit) * 100;
  const freshShare = (Math.max(0, context.totalTokens - context.cachedTokens) / limit) * 100;
  const hasLoop = context.totalTokens > 0 || isRunning || Boolean(pendingConfirm);

  return (
    <aside className="sv-gauge" aria-label={t.aria} data-testid="context-gauge">
      <button
        type="button"
        data-testid="toggle-luminous-lens"
        className="sv-gauge-head"
        aria-expanded={false}
        aria-label={t.openLens}
        title={t.openLens}
        onClick={onOpenLens}
      >
        <span>{t.lens}</span>
        <span className="sv-label" style={{ letterSpacing: 0 }}>
          ⌘.
        </span>
      </button>

      <div className="sv-gauge-total">{formatTokensCompact(context.totalTokens)}</div>
      <div className="sv-label" style={{ letterSpacing: 0, paddingBlockStart: 3 }}>
        / {formatTokensCompact(limit)} · {usedPercent(context)}%
      </div>

      <div
        className="sv-ruler-v"
        role="img"
        aria-label={t.rulerAria(formatTokensCompact(context.totalTokens), formatTokensCompact(limit), cachePct)}
      >
        <div className="sv-ruler-scale">
          {marks.slice(0, 4).map((m) => (
            <span key={m}>{m}</span>
          ))}
        </div>
        <div className="sv-ruler-tape">
          {buckets.map((b) => [
            b.cached > 0 && (
              <span
                key={`${b.key}-c`}
                className="sv-hatch"
                style={{ blockSize: `${(b.cached / limit) * 100}%` }}
              />
            ),
            b.fresh > 0 && (
              <span key={`${b.key}-f`} data-kind="new" style={{ blockSize: `${(b.fresh / limit) * 100}%` }} />
            ),
          ])}
        </div>
        <div className="flex flex-col text-[11px] leading-[14px]" style={{ color: 'var(--sv-ink-muted)' }}>
          {cachedShare > 0 && (
            <span
              className="overflow-hidden"
              style={{
                blockSize: `${cachedShare}%`,
                minBlockSize: 30,
                borderBlockStart: '1px solid var(--sv-ink-subtle)',
                paddingBlockStart: 3,
              }}
            >
              {t.reused}
              <br />
              <span className="sv-num" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
                {cachePct}%
              </span>
            </span>
          )}
          {freshShare > 0 && (
            <span
              className="overflow-hidden"
              style={{
                blockSize: `${freshShare}%`,
                minBlockSize: 17,
                borderBlockStart: '1px solid var(--sv-ink-subtle)',
                borderBlockEnd: '1px solid var(--sv-ink-subtle)',
                paddingBlockStart: 1,
              }}
            >
              {t.fresh}
            </span>
          )}
        </div>
      </div>
      <div className="sv-label" style={{ letterSpacing: 0, lineHeight: '16px' }}>
        {marks[4]}
      </div>

      <dl className="sv-gauge-legend">
        {buckets.map((b) => (
          <div key={b.key} className="contents">
            <dt>{b.shortLabel}</dt>
            <dd>{formatTokensCompact(b.tokens)}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-auto pt-4">
        <div className="sv-label pb-2">
          {hasLoop ? t.loopOfTurn(`T${String(Math.max(1, beat.turnIndex)).padStart(2, '0')}`) : t.loop}
        </div>
        {hasLoop ? (
          <ul className="sv-beat-list">
            {beatNames().map((name, i) => {
              const state = beatMarks[i];
              return (
                <li key={name} data-state={state}>
                  <span className="sv-mark" data-kind={state === 'done' ? 'ink' : state} aria-hidden="true" />
                  {name}
                  {state === 'wait' ? ` · ${t.waiting}` : state === 'run' ? ` · ${t.running}` : ''}
                </li>
              );
            })}
          </ul>
        ) : (
          <ul className="sv-beat-list">
            <li>
              <span className="sv-mark" data-kind="todo" aria-hidden="true" />
              {t.ready}
            </li>
          </ul>
        )}
      </div>
    </aside>
  );
}
