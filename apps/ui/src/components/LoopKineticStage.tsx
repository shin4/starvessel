import { useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ConfirmRequest, ContextSnapshot, HookApplied, LoopBeat, SessionEntry } from '../core/client';
import { indexTurns, type Inspection, type TurnIndex } from '../core/stream-reducer';
import { getT, useT, type Messages } from '../i18n';
import { formatTokensCompact } from './context-ruler';
import { ContextBreakdown, RequestContext } from './RequestContext';
import { RequestTrace, Step, revealDetails } from './RequestTrace';
import { requestContext, requestIndex, requestMeter, requestsForTurn, turnActions, type RequestSnapshot } from './request-history';

interface KineticInput {
  beat: LoopBeat;
  context: ContextSnapshot;
  entries: SessionEntry[];
  turns?: TurnIndex;
  selectedTurnIndex: number;
  pendingHooks?: HookApplied[];
  isRunning: boolean;
  pendingConfirm: ConfirmRequest | null;
}

export interface LoopKineticStageProps extends KineticInput {
  inspection?: Inspection;
  onSelectTurn?: (turnIndex: number) => void;
  onRevealPath?: (path: string) => void;
  onJumpToEntry?: (entry: SessionEntry, hookId?: string) => void;
}

/** A request selection changes the input inspector only. The turn and its pending decision stay intact. */
export function deriveKineticLoopModel({
  beat, context, entries, turns = indexTurns(entries), selectedTurnIndex, selectedEntryId,
  isRunning, pendingConfirm, pendingHooks, messages = getT(),
}: KineticInput & { selectedEntryId?: string; messages?: Messages }) {
  const current = selectedTurnIndex === turns.current.number;
  const user = current ? turns.current.user : turns.branches.find(b => b.number === selectedTurnIndex)?.user;
  const pending = current ? pendingConfirm : null;
  const running = current && (isRunning || beat.state === 'checking' || beat.state === 'settling');
  const streaming = running && beat.state === 'reasoning';
  const steps = requestsForTurn(entries, turns, selectedTurnIndex, streaming, pendingHooks);
  const actions = turnActions(steps, pending);
  const last = steps.at(-1)?.assistant;
  const stopped = !running && !pending && (current && beat.state === 'done' && Boolean(beat.rationale)
    || Boolean(last?.tool_calls?.length) || !last);
  const reply = !pending && !stopped && !running && last?.text ? last : undefined;
  const index = requestIndex(steps, selectedEntryId);
  const request = steps[index];
  const assistant = request?.assistant;
  const live = current && index === steps.length - 1;
  const snapshot: RequestSnapshot | undefined = assistant?.context ? requestContext(entries, assistant, messages)
    : live && context.totalTokens ? context : undefined;
  const cacheKnown = assistant?.context ? assistant.usage?.cached_read !== undefined
    : !streaming && Boolean(snapshot?.cachedTokens);
  return { user, current, steps, actions, pending, running, stopped, reply, index, request, snapshot, cacheKnown,
    streaming: live && streaming };
}

function Pager({ kind, label, index, total, prev, next, select }: {
  kind: 'turn' | 'request'; label: string; index: number; total: number; prev: string; next: string;
  select?: (index: number) => void;
}) {
  const controls = select && total > 1;
  return (
    <span className="sv-request-pager">
      {controls && <button type="button" data-testid={'porthole-prev-' + kind} aria-label={prev}
        disabled={index <= 1} onClick={() => select(index - 1)}><ChevronLeft size={14} /></button>}
      <span data-testid={'porthole-' + kind + '-label'}>{label}</span>
      {controls && <button type="button" data-testid={'porthole-next-' + kind} aria-label={next}
        disabled={index >= total} onClick={() => select(index + 1)}><ChevronRight size={14} /></button>}
    </span>
  );
}

export function LoopKineticStage(props: LoopKineticStageProps) {
  const { entries, turns = indexTurns(entries), selectedTurnIndex: turn, onSelectTurn, onRevealPath, onJumpToEntry } = props;
  const messages = useT();
  const t = messages.loopStage;
  const [requestsOpen, setRequestsOpen] = useState(false);
  const [requestId, setRequestId] = useState<string>();
  const { beat, context, isRunning, pendingConfirm, pendingHooks } = props;
  const model = useMemo(() => deriveKineticLoopModel({
    entries, turns, selectedTurnIndex: turn, selectedEntryId: requestId, beat, context,
    isRunning, pendingConfirm, pendingHooks, messages,
  }), [entries, turns, turn, requestId, beat, context, isRunning, pendingConfirm, pendingHooks, messages]);
  const { user, current, steps, actions, pending, running, stopped, reply, request, index, snapshot } = model;
  if (!user) return <p className="sv-lens-sec sv-lens-empty" data-testid="empty-porthole">{t.empty}</p>;

  const first = steps[0]?.assistant;
  const initial = first?.context && steps.length > 1 ? requestMeter(first) : undefined;
  const hasMidSessionNotes = snapshot?.midSessionNotes ?? entries.some(e =>
    e.type === 'notes' && e.items?.length && turns.nodes.get(e.id)?.assistant);
  const assistant = request?.assistant;
  const answer = reply?.text?.trim().slice(0, 180).split(/\n\s*\n/, 1)[0]
    .replace(/^#{1,6}\s+/, '').replace(/(\*\*|`)(.+?)\1/g, '$2');
  const calls = assistant?.tool_calls ?? [];
  const source = [user.provider, user.model].filter(Boolean).join(' / ');
  const explanation = assistant?.thought?.summary || (assistant !== reply && assistant?.text);
  const waiting = pending?.toolName === 'rule';
  return (
    <div className="sv-turn-view">
      <section aria-label={t.loopAria} data-testid="loop-kinetic-stage" className="sv-lens-sec">
        <div className="sv-turn-head">
          <Pager kind="turn" label={t.turn(turn)} index={turn} total={turns.total}
            prev={t.prevTurn} next={t.nextTurn} select={onSelectTurn} />
          {!current && onSelectTurn ? (
            <button type="button" className="sv-link" onClick={() => onSelectTurn(turns.current.number)}>
              {t.backToCurrent}
            </button>
          ) : !pending && !stopped && <span>{running ? t.running : t.progress.done}</span>}
        </div>
        {user.text && <p className="sv-turn-prompt" title={user.text}>{user.text}</p>}
        <div className="sv-turn-steps" data-testid="turn-steps">
          {initial && initial.totalTokens > 0 && first && (
            <Step testId="initial-context" label={t.prepare} status={t.tokenCount(formatTokensCompact(initial.totalTokens))}>
              {() => {
                const start = requestContext(entries, first, messages);
                return <ContextBreakdown context={start} hasMidSessionNotes={start.midSessionNotes} onRevealPath={onRevealPath} />;
              }}
            </Step>
          )}
          <RequestTrace actions={actions} inspection={props.inspection} running={running || !!pending} onJump={onJumpToEntry} />
          {waiting && <Step testId="rule-pause" label={t.rulePause} status={t.waiting} note={pending.reason} waiting />}
          {running && !pending && <Step testId="turn-progress" label={t.progress[beat.state]} />}
          {stopped && <Step testId="turn-stopped" label={t.stopped}
            summary={current && beat.rationale || t.noNext} />}
          {answer && reply && <Step testId="turn-reply" label={actions.length ? t.reply : t.directReply} summary={answer}
            locate={onJumpToEntry && (() => onJumpToEntry(reply))} />}
        </div>
      </section>

      {steps.length > 0 && <section className="sv-lens-sec sv-request-info">
        <button className="sv-lens-toggle" data-testid="toggle-requests" type="button" aria-expanded={requestsOpen}
          onClick={() => { setRequestsOpen(!requestsOpen); setRequestId(undefined); }}>
          <span>{t.requests}</span><span className="sv-num">{t.times(steps.length)}</span>
          {requestsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        {requestsOpen && <div ref={revealDetails} data-testid="model-request" className="sv-model-request">
          <div className="flex items-center justify-between gap-2">
            <Pager kind="request" label={t.request(index + 1, steps.length)} index={index + 1} total={steps.length}
              prev={t.prevRequest} next={t.nextRequest} select={n => setRequestId(steps[n - 1].assistant?.id)} />
            <span className="sv-num truncate" title={source}>{source}</span>
          </div>
          <p>{calls.length ? t.proposedTools(calls.map(c => c.name).join(' · ')) : model.streaming ? t.progress.reasoning : t.noTools}</p>
          {explanation && <p className="sv-model-text">{explanation}</p>}
          {assistant?.usage && <p>{t.outputTokens(assistant.usage.out)}</p>}
          {steps[index + 1] && <p>{request.returned ? t.back(index + 2) : t.continue(index + 2)}</p>}
          {!snapshot && <p>{t.noContext}</p>}
        </div>}
        {snapshot && <RequestContext key={assistant?.id ?? 'live'} context={snapshot} cacheKnown={model.cacheKnown}
          pending={model.streaming} requestNumber={requestsOpen ? index + 1 : undefined}
          hasMidSessionNotes={hasMidSessionNotes} onRevealPath={onRevealPath} />}
      </section>}
    </div>
  );
}
