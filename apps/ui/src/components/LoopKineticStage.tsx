import { Fragment, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ConfirmRequest, ContextSnapshot, HookApplied, LoopBeat, Rule, SessionEntry } from '../core/client';
import { indexTurns, isNearBottom, type Inspection, type TurnIndex } from '../core/stream-reducer';
import { useT } from '../i18n';
import { COMPACT_AT, formatTokensCompact, rulerScale, type RulerScale } from './context-ruler';
import { RequestContext } from './RequestContext';
import { FoldedRequest, RequestBlock, Row, type Jump } from './RequestTrace';
import {
  findInspected, liveContents, requestContents, requestMeter, roundEvents, roundsForTurn, type LiveTurn, type RoundEvent,
} from './request-history';

/** Turns with more requests than this fold the settled ones to a line each. */
const FOLD_ABOVE = 6;

interface TurnInput {
  beat: LoopBeat;
  context: ContextSnapshot;
  entries: SessionEntry[];
  turns?: TurnIndex;
  selectedTurnIndex: number;
  pendingHooks?: HookApplied[];
  isRunning: boolean;
  pendingConfirm: ConfirmRequest | null;
}

export interface LoopKineticStageProps extends TurnInput {
  rules?: Rule[];
  inspection?: Inspection;
  onSelectTurn?: (turnIndex: number) => void;
  onRevealPath?: (path: string) => void;
  onRevealJsonl?: () => void;
  onJumpToEntry?: Jump;
}

const modelOf = (user?: SessionEntry) => [user?.provider, user?.model].filter(Boolean).join(' / ');

/** Only lookups, commands and edits that went through may fold. Decisions, failures and steers stay in view. */
function routine(events: RoundEvent[]) {
  return events.every(event => event.kind === 'tool'
    ? event.tool.result?.ok && !event.tool.result.skipped && !event.tool.result.uncertain && !event.tool.result.interrupted
    : event.kind === 'rule' ? !event.hook.exitCode : ['model', 'reminder', 'lookups', 'change'].includes(event.kind));
}

export function turnModel({
  beat, context, entries, turns = indexTurns(entries), selectedTurnIndex: turn, isRunning, pendingConfirm, pendingHooks,
}: TurnInput) {
  const current = turn === turns.current.number;
  const user = current ? turns.current.user : turns.branches.find(b => b.number === turn)?.user;
  const pending = current ? pendingConfirm : null;
  const running = current && (isRunning || beat.state === 'checking' || beat.state === 'settling');
  // The reply is committed just before the beat moves on. Its record already holds this snapshot.
  const recorded = turns.current.assistant?.context && requestMeter(turns.current.assistant).totalTokens === context.totalTokens;
  const live: LiveTurn | undefined = current ? {
    streaming: running && beat.state === 'reasoning' && !recorded,
    acting: running && beat.state === 'acting',
    running, pending, context, hooks: pendingHooks,
  } : undefined;
  const rounds = roundsForTurn(entries, turns, turn, live);
  const events = rounds.map((round, i) => roundEvents(round, rounds[i - 1], round === rounds.at(-1) ? live : undefined));
  const last = rounds.at(-1);
  const stopped = !running && !pending && (current && beat.state === 'done' && Boolean(beat.rationale)
    || Boolean(last?.assistant?.tool_calls?.length) || !last);
  const meters = rounds.flatMap(r => r.meter ? [r.meter] : []);
  const before = rounds.flatMap(r => r.meter && r.previous?.context ? [requestMeter(r.previous)] : []);
  const scale = meters.length > 0
    ? rulerScale(Math.max(...[...meters, ...before].map(m => m.totalTokens)), meters.at(-1)!.limitTokens) : undefined;
  const draft = live?.streaming ? entries.findLast(e => e.type === 'assistant' && e.synthetic && !e.peer_track) : undefined;
  const switched = modelOf(turns.nodes.get(user?.parent ?? '')?.user);
  return { user, current, pending, running, stopped, rounds, events, scale,
    phase: draft?.text ? 'replying' as const : draft?.thought?.summary ? 'thinking' as const : 'waiting' as const,
    modelName: modelOf(user), switched: Boolean(switched && modelOf(user) && switched !== modelOf(user)) };
}

function Ruler({ scale }: { scale: RulerScale }) {
  const t = useT().loopStage;
  const { max, major, minor, whole } = scale;
  // An open scale runs on past the last number to the edge of the drawer.
  const count = Math.floor((whole ? max : max * 1.08) / minor + 0.001) + 1;
  const mid = Math.round(major / minor / 2);
  const ticks = Array.from({ length: count }, (_, i) => i);
  const x = (tokens: number) => (tokens / max) * 100 + '%';
  return (
    <div className="sv-ruler" data-testid="token-ruler" data-whole={whole} role="img"
      aria-label={t.rulerAria(formatTokensCompact(max), whole)}>
      <div aria-hidden="true">
        <svg height="16" width="100%" shapeRendering="crispEdges">
          <g transform="translate(.5)">
            {ticks.map(i => {
              const at = x(i * minor);
              return <line key={i} x1={at} x2={at} y1={i % (mid * 2) === 0 ? 7 : i % mid === 0 ? 10 : 12} y2="15" />;
            })}
            {whole && <line x1={COMPACT_AT * 100 + '%'} x2={COMPACT_AT * 100 + '%'} y1="7" y2="15" stroke="var(--sv-ink)" />}
          </g>
        </svg>
        {ticks.filter(i => i % (mid * 2) === 0 && i * minor <= max * 1.001).map(i => {
          const end = i * minor >= max * 0.999;
          return <span key={i} style={end ? { insetInlineEnd: 4 } : { insetInlineStart: `calc(${x(i * minor)} + 5px)` }}>
            {formatTokensCompact(Math.round(i * minor))}
          </span>;
        })}
      </div>
    </div>
  );
}

/** Nothing sent yet: teach the reading with the same drawing. */
function EmptyPorthole() {
  const t = useT().loopStage;
  const g = t.guide;
  return (
    <div className="sv-scroll sv-lens-scroll sv-guide" data-testid="empty-porthole">
      <h2>{g.title}</h2>
      <p>{g.intro}</p>
      <div className="sv-request">
        <div className="sv-request-head"><span>{g.request}</span><small>{g.requestNote}</small></div>
        <div className="sv-bar" aria-hidden="true">
          <span className="sv-hatch" style={{ width: '50%' }} />
          <span data-kind="new" style={{ insetInlineStart: '50%', width: '20%' }} />
        </div>
        <div className="sv-guide-legend"><span>{g.hatch}</span><span>{g.solid}</span></div>
        <div className="sv-trace">
          <Row who="model">{g.model}</Row>
          <Row who="you">{g.you}</Row>
          <Row who="vessel" mark="todo" line="start">{g.vessel}</Row>
          <Row who="rule" mark="todo" line="both">{g.rule}</Row>
        </div>
      </div>
      <div className="sv-request">
        <span className="sv-return" aria-hidden="true" style={{ '--end': '82%' } as CSSProperties} />
        <div className="sv-request-head"><span>{g.next}</span></div>
        <div className="sv-bar" aria-hidden="true">
          <span className="sv-hatch" style={{ width: '70%' }} />
          <span data-kind="new" style={{ insetInlineStart: '70%', width: '12%' }} />
        </div>
        <p>{g.nextNote}</p>
      </div>
    </div>
  );
}

/**
 * 「往返」: one block per model request, what each side did with it, and the line that
 * carries results into the next request. The pinned lower half shows what one request held.
 */
export function LoopKineticStage(props: LoopKineticStageProps) {
  const { entries, turns = indexTurns(entries), selectedTurnIndex: turn, beat, context, isRunning, pendingConfirm, pendingHooks,
    rules, inspection, onSelectTurn, onRevealPath, onRevealJsonl, onJumpToEntry } = props;
  const messages = useT();
  const t = messages.loopStage;
  const model = useMemo(() => turnModel({
    entries, turns, selectedTurnIndex: turn, beat, context, isRunning, pendingConfirm, pendingHooks,
  }), [entries, turns, turn, beat, context, isRunning, pendingConfirm, pendingHooks]);
  const { user, current, pending, running, stopped, rounds, events, scale } = model;

  // The newest request stays selected until another one is picked.
  const [picked, setPicked] = useState<number>();
  const [opened, setOpened] = useState<number[]>([]);
  const [handled, setHandled] = useState<Inspection>();
  const hit = useMemo(() => inspection && findInspected(rounds, events, inspection), [rounds, events, inspection]);
  const keepOpen = (index: number) => setOpened(prev => prev.includes(index) ? prev : [...prev, index]);
  const pick = (index: number) => {
    setPicked(index === rounds.length - 1 ? undefined : index);
    keepOpen(index);
  };
  if (inspection !== handled) {
    setHandled(inspection);
    if (hit) pick(hit.index);
  }

  const scroller = useRef<HTMLDivElement>(null);
  // A running turn opens at its newest request and follows it until the user looks at something else.
  const follow = useRef(running || Boolean(pending));
  useLayoutEffect(() => {
    // Reveal the selection once on open. Explicit step links handle their own scroll.
    if (!inspection && !follow.current) {
      scroller.current?.querySelector('.sv-request[data-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
    }
  }, []);
  useLayoutEffect(() => {
    if (inspection) follow.current = false;
  }, [inspection]);
  useLayoutEffect(() => {
    if (follow.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [model]);

  const index = picked ?? rounds.length - 1;
  const round = rounds.at(index);
  const contents = useMemo(() => !round?.meter ? undefined
    : round.assistant ? requestContents(entries, round.assistant, messages, round.previous)
      : liveContents(context, entries, turns, round.previous), [round, entries, context, turns, messages]);
  if (!user) return <EmptyPorthole />;

  const shut = rounds.map((_, i) => rounds.length > FOLD_ABOVE && i < rounds.length - 1 && !opened.includes(i) && routine(events[i]));
  const compacting = running && beat.state === 'compacting';
  const select = (index: number) => {
    follow.current = index === rounds.length - 1;
    pick(index);
  };
  return (
    <>
      <div ref={scroller} className="sv-scroll sv-lens-scroll" data-testid="loop-kinetic-stage" onScroll={e => {
        const { scrollTop, clientHeight, scrollHeight } = e.currentTarget;
        follow.current = isNearBottom(scrollTop, clientHeight, scrollHeight);
      }}>
        <div className="sv-turn-head">
          <span className="sv-turn-pager">
            {onSelectTurn && turns.total > 1 && <button type="button" data-testid="porthole-prev-turn" aria-label={t.prevTurn}
              disabled={turn <= 1} onClick={() => onSelectTurn(turn - 1)}><ChevronLeft size={14} aria-hidden="true" /></button>}
            <span className="sv-num" data-testid="porthole-turn-label" title={t.turn(turn)}>{String(turn).padStart(2, '0')}</span>
            {onSelectTurn && turns.total > 1 && <button type="button" data-testid="porthole-next-turn" aria-label={t.nextTurn}
              disabled={turn >= turns.total} onClick={() => onSelectTurn(turn + 1)}><ChevronRight size={14} aria-hidden="true" /></button>}
          </span>
          <span className="sv-turn-status">
            {rounds.length > 0 && <span>{t.requestCount(rounds.length)}</span>}
            {!current && onSelectTurn ? (
              <button type="button" className="sv-link" onClick={() => onSelectTurn(turns.current.number)}>{t.backToCurrent}</button>
            ) : pending ? <span className="sv-wait"><span className="sv-mark" data-kind="wait" aria-hidden="true" />{t.marks.wait}</span>
              : <span data-running={running}>{running ? t.marks.run : stopped ? t.stopped : t.ended}</span>}
          </span>
        </div>
        {user.text && <p className="sv-turn-prompt" title={user.text}>{user.text}</p>}
        {scale && <Ruler scale={scale} />}
        {scale?.whole && <p className="sv-ruler-limit" style={{ inlineSize: `calc((100cqi - 40px) * ${COMPACT_AT} + 1px)` }}>
          {t.compactAt(COMPACT_AT * 100)}
        </p>}

        <div data-testid="turn-steps">
          {model.switched && <Row who="you">{t.switchedModel} <code className="sv-mono">{model.modelName}</code></Row>}
          {rounds.map((r, i) => {
            const returned = i > 0 && !shut[i - 1] && rounds[i - 1].sent.length > 0;
            return (
              <Fragment key={i}>
                {r.compacted && <div className="sv-compaction" data-testid="compaction">
                  <Row who="vessel" line={returned ? 'pass' : undefined} meta={r.meter && r.previous?.context && (
                    <span className="sv-num">
                      {formatTokensCompact(requestMeter(r.previous).totalTokens)} → {formatTokensCompact(r.meter.totalTokens)}
                    </span>
                  )}>{t.compaction}</Row>
                </div>}
                {shut[i] ? <FoldedRequest n={i + 1} round={r} scale={scale} onSelect={() => select(i)} /> : (
                  <RequestBlock n={i + 1} round={r} events={events[i]} scale={scale} selected={i === index}
                    returned={returned} next={i < rounds.length - 1 && !shut[i + 1]} rules={rules}
                    inspected={hit?.index === i ? hit.event : undefined} inspection={inspection}
                    progress={t.progress[model.phase]} modelName={model.modelName} onJump={onJumpToEntry}
                    onSelect={() => select(i)} onOpen={() => {
                      follow.current = false;
                      keepOpen(i);
                    }} />
                )}
              </Fragment>
            );
          })}
          {running && (compacting || !rounds.length) && <div className="sv-compaction" data-testid="turn-progress">
            <Row who="vessel" mark="run">{compacting ? t.compaction : t.preparing}</Row>
          </div>}
          {stopped && <p className="sv-turn-stopped" data-testid="turn-stopped">
            {t.stopped}<span>{current && beat.rationale || t.noNext}</span>
          </p>}
        </div>
      </div>
      <RequestContext n={index + 1} round={round} contents={contents}
        onRevealPath={onRevealPath} onRevealJsonl={onRevealJsonl} />
    </>
  );
}
