import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowUpLeft } from 'lucide-react';
import type { Rule, SessionEntry, ToolCallItem } from '../core/client';
import { formatTokenDelta, isAskModeCommand, type Inspection } from '../core/stream-reducer';
import { useT, type Messages } from '../i18n';
import { formatTokensCompact, type RulerScale } from './context-ruler';
import {
  describeToolArgs, excerpt, formatDurationMs, otherArgs, requestMeter, ruleCommand, wasSent,
  type Round, type RoundEvent, type ToolStep,
} from './request-history';

export type Jump = (entry: SessionEntry, hookId?: string) => void;
type Stage = Messages['loopStage'];
type Mark = keyof Stage['marks'];

/** Reveal a newly opened section together with its trigger, without stealing focus. */
export function revealDetails(node: HTMLElement | null) {
  node?.parentElement?.scrollIntoView?.({ block: 'nearest' });
}

/** Share of the turn's ruler, so every bar in a turn uses one scale. */
function onRuler(tokens: number, scale: RulerScale) {
  return Math.min(100, (tokens / scale.max) * 100) + '%';
}

interface RowProps {
  who: keyof Stage['who'];
  children: ReactNode;
  /** Failures and reasons. Unlike the text, they are never cut short. */
  note?: ReactNode;
  meta?: ReactNode;
  mark?: Mark;
  /** The return line: starts at this row, runs past it, or stops at it on the way. */
  line?: 'start' | 'pass' | 'both';
  target?: Inspection;
  onOpen?: () => void;
  detail?: () => ReactNode;
}

/** One thing somebody did. Keep large outputs out of the DOM until a row is opened. */
export function Row({ who, children, note, meta, mark, line, target, onOpen, detail }: RowProps) {
  const t = useT().loopStage;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!target) return;
    setOpen(true);
    button.current?.focus({ preventScroll: true });
    button.current?.scrollIntoView?.({ block: 'nearest' });
  }, [target]);
  const cells = (
    <>
      <span className="sv-trace-who">{t.who[who]}</span>
      <span className="sv-trace-body"><span>{children}</span>{note}</span>
      {meta && <span className="sv-trace-meta">{meta}</span>}
      {mark && <span role="img" className="sv-mark" data-kind={mark} aria-label={t.marks[mark]} />}
    </>
  );
  return (
    <div className="sv-trace-row" data-testid="trace-row" data-line={line} data-kind={mark}>
      {detail ? (
        <button ref={button} type="button" data-testid="inspect-execution" aria-expanded={open} onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}>{cells}</button>
      ) : <div>{cells}</div>}
      {open && detail && <div ref={revealDetails} className="sv-trace-detail" data-testid="execution-detail">{detail()}</div>}
    </div>
  );
}

function Ms({ value }: { value: number }) {
  return <span className="sv-num">{formatDurationMs(value)}</span>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <p><span>{label}</span><span>{children}</span></p>;
}

/** Browsers wrap in the middle of `--flag`, so flags stay in one piece. */
function Code({ children }: { children: string }) {
  return <code className="sv-mono">{children.split(/(?<=\s)(-\S+)/).map((part, i) => i % 2 ? <span key={i}>{part}</span> : part)}</code>;
}

/** Wording for a built-in tool. Older sessions can hold names that no longer exist. */
function wording(known: Record<string, string>, tool: string, other: (tool: string) => string) {
  return Object.hasOwn(known, tool) ? known[tool] : other(tool);
}

function toolTarget({ proposal, result, confirm }: ToolStep) {
  const call = result?.executed_call ?? proposal;
  return confirm?.commandOrPath || (call && describeToolArgs(call.args)) || result?.summary || '';
}

/** What the model asked for, when it called tools without saying anything. */
function askedFor(calls: ToolCallItem[], t: Stage) {
  if (calls.length !== 1) return calls.length ? t.asksMany(calls.length) : t.noText;
  return wording(t.asks, calls[0].name, t.asksOther);
}

interface EventProps {
  event: RoundEvent;
  round: Round;
  /** Number of the request that carried the result, when it is recorded. */
  sentTo?: number;
  /** What the model is doing while its reply has no committed entry. */
  progress: string;
  modelName: string;
  rules?: Rule[];
  row: Pick<RowProps, 'line' | 'target' | 'onOpen'>;
  onJump?: Jump;
}

function EventRow({ event, round, sentTo, progress, modelName, rules, row, onJump }: EventProps) {
  const messages = useT();
  const { loopStage: t, porthole, turnStream: s } = messages;
  const done: Mark | undefined = row.line === 'pass' ? undefined : 'ink';
  const foot = (entry?: SessionEntry, hookId?: string) => (sentTo || entry && onJump) && (
    <div className="sv-trace-foot">
      <span>{sentTo && t.sentTo(sentTo)}</span>
      {entry && onJump && (
        <button type="button" className="sv-link" onClick={() => onJump(entry, hookId)}>
          <ArrowUpLeft size={12} aria-hidden="true" />{t.viewInChat}
        </button>
      )}
    </div>
  );

  switch (event.kind) {
    case 'model': {
      const reply = round.assistant;
      if (!reply) return <Row {...row} who="model" mark="run">{progress}</Row>;
      return (
        <Row {...row} who="model" detail={() => (
          <>
            {modelName && <Fact label={t.who.model}>{modelName}</Fact>}
            {reply.usage && <Fact label={t.output}>{t.tokenCount(reply.usage.out)}</Fact>}
            {reply.thought?.summary && <Fact label={t.thinking}>{reply.thought.summary}</Fact>}
            {foot(reply)}
          </>
        )}>{excerpt(reply.text) || askedFor(reply.tool_calls ?? [], t)}</Row>
      );
    }
    case 'edited': {
      const args = event.tool.proposal?.args ?? {};
      const asked = describeToolArgs(args);
      const rest = otherArgs(args);
      const long = asked.length > 80;
      return (
        <Row {...row} who="you" note={asked && <small>{t.originalArgs} <Code>{long ? asked.slice(0, 80) + '…' : asked}</Code></small>}
          detail={long || rest ? () => <pre>{[asked, rest].filter(Boolean).join('\n')}</pre> : undefined}>
          {t.editedArgs}
        </Row>
      );
    }
    case 'lookups':
      return (
        <Row {...row} who="vessel" mark={done} detail={() => event.tools.map((tool, i) => (
          <EventRow key={i} event={{ kind: 'tool', tool }} {...{ round, sentTo, progress, modelName, onJump }}
            row={{ line: row.line && 'pass', target: row.target && tool.result?.id === row.target.entryId ? row.target : undefined }} />
        ))}>{t.lookups(event.tools.length)}</Row>
      );
    case 'change': {
      const { change, entry } = event;
      return (
        <Row {...row} who="vessel" mark={done} note={change.reverted && <small>{s.reverted}</small>} detail={() => (
          <>{change.diffPreview && <pre>{change.diffPreview}</pre>}{foot(entry)}</>
        )}>
          {t.changed} <Code>{change.path}</Code> <Counts changes={[change]} />
        </Row>
      );
    }
    case 'note': {
      const { type, text = '' } = event.entry;
      const mine = type !== 'feedback';
      return (
        <Row {...row} who={mine ? 'you' : 'vessel'} mark={done} detail={() => foot(event.entry)}>
          {(mine ? type === 'steer' ? t.steered : t.followedUp : t.told)(text)}
        </Row>
      );
    }
    case 'reminder':
    case 'rule': {
      const { hook, owner, feedback } = event;
      const failed = Boolean(hook.exitCode);
      const output = hook.kind === 'run' ? feedback?.text?.split('：').slice(1).join('：') : hook.summary !== hook.ruleName && hook.summary;
      return (
        <Row {...row} who="rule" mark={event.kind === 'reminder' ? undefined : done}
          note={failed && <strong>{t.exitCode(hook.exitCode!)}</strong>}
          meta={hook.durationMs !== undefined && <Ms value={hook.durationMs} />}
          detail={() => (
            <>
              <Fact label={t.who.rule}>{hook.ruleName}</Fact>
              <Fact label={t.moment}>{porthole.slotShort[hook.slot]}</Fact>
              {hook.exitCode === 0 && <p>{t.exitCode(0)}</p>}
              {output && <pre>{output}</pre>}
              {hook.kind === 'hint' && <p>{t.hintNote}</p>}
              {foot(owner, hook.ruleId)}
            </>
          )}>
          {hook.kind === 'run' ? <>{hook.slot === 'before_stop' ? t.finalCheck : t.check} <Code>{ruleCommand(hook)}</Code></>
            : (event.kind === 'reminder' ? t.attached : t.reminded)(hook.ruleName)}
        </Row>
      );
    }
    case 'pause':
      return (
        <Row {...row} who="you" mark="wait" note={<small>{event.confirm.reason || t.approveWhere}</small>}>
          {t.approveContinue}
        </Row>
      );
    case 'checking':
      return <Row {...row} who="rule" mark="run">{t.checking}</Row>;
  }

  const { tool } = event;
  const { proposal, result, confirm, state } = tool;
  const call = result?.executed_call ?? proposal;
  const name = call?.name ?? confirm?.toolName ?? result?.tool_name ?? t.toolFallback;
  const object = toolTarget(tool);
  const target = <Code>{object}</Code>;
  const args: ToolCallItem['args'] | undefined = confirm && confirm.toolName !== 'exec' ? JSON.parse(confirm.argsJson) : call?.args;
  const rest = args && otherArgs(args);
  if (confirm) return (
    <Row {...row} who="you" mark="wait" detail={() => <>{rest && <pre>{rest}</pre>}{foot(round.assistant)}</>}
      note={<small>{isAskModeCommand(confirm) || !confirm.reason ? t.approveWhere : confirm.reason}</small>}>
      {wording(t.approve, name, t.approveOther)} {target}
    </Row>
  );
  if (result?.skipped) {
    // The daemon records both kinds of skip as text: 「已跳过：」 plus the user's reason or the rule's ID.
    const reason = (result.output ?? '').replace(/^已跳过：/, '');
    const id = /^规则 (.+) 已跳过$/.exec(reason)?.[1];
    return (
      <Row {...row} who={id ? 'rule' : 'you'} mark={done} detail={() => <>{rest && <pre>{rest}</pre>}{foot(result)}</>}
        note={<small>{id ? rules?.find(r => r.id === id)?.name ?? id : reason}</small>}>
        {t.skip} {target}
      </Row>
    );
  }

  const unsure = result?.uncertain ? s.uncertain : result?.interrupted ? s.interrupted
    : result ? result.ok === undefined && t.unconfirmed : !state && t.unconfirmed;
  const failed = !unsure && result && !result.ok;
  // Records from before executed arguments were kept only show what the model asked for.
  const legacy = result && !unsure && !result.executed_call && result.skipped === undefined;
  const summary = result?.summary || '';
  const output = result?.output && result.output !== summary ? result.output : '';
  // The daemon's summary of a file tool repeats the row. Only a notice behind it is news.
  const news = summary.includes(object) ? summary.split(' · ').slice(1).join(' · ') : summary;
  const changes = result?.changes?.filter(c => c.source === 'starvessel') ?? [];
  return (
    <Row {...row} who="vessel" mark={unsure ? undefined : state ?? done}
      meta={state ? t.states[state] : result?.duration_ms !== undefined && !unsure && <Ms value={result.duration_ms} />}
      detail={() => (
        <>
          {rest && <pre>{rest}</pre>}
          {legacy && <p>{t.legacyArgs}</p>}
          {result && !failed && !unsure && news && <p>{news}</p>}
          {result && (output || !summary) && <pre>{output || t.noOutput}</pre>}
          {result?.blob && <p>{['edit', 'write'].includes(name) ? t.diffTruncated : t.truncated}</p>}
          {foot(result ?? round.assistant)}
        </>
      )}
      note={(
        <>
          {(unsure || failed) && <strong>{unsure || summary || s.failed}</strong>}
          {unsure && summary && <small>{summary}</small>}
          {changes.some(c => c.reverted) && <small>{s.reverted}</small>}
        </>
      )}>
      {wording(t.verbs, name, t.use)} {target}{changes.length > 0 && <> <Counts changes={changes} /></>}
    </Row>
  );
}

function Counts({ changes }: { changes: { added: number; removed: number }[] }) {
  const sum = (key: 'added' | 'removed') => changes.reduce((n, c) => n + c[key], 0);
  return <span className="sv-num sv-trace-counts">+{sum('added')} −{sum('removed')}</span>;
}

/** Hatch = reused cache, solid = newly computed. An outline means the split isn't known. */
function Bar({ round, scale }: { round: Round; scale: RulerScale }) {
  const t = useT().loopStage;
  const { totalTokens: total, cachedTokens, cacheKnown } = round.meter!;
  const cached = Math.min(cachedTokens, total);
  const before = round.previous?.context ? requestMeter(round.previous).totalTokens : 0;
  return (
    <div className="sv-bar" role="img" aria-label={[formatTokensCompact(total),
      ...cacheKnown ? [t.reused, formatTokensCompact(cached), t.fresh, formatTokensCompact(total - cached)]
        : [round.assistant ? t.noCache : t.awaitUsage]].join(' ')}>
      {cacheKnown ? (
        <>
          {cached > 0 && <span className="sv-hatch" style={{ width: onRuler(cached, scale) }} />}
          <span data-kind="new" style={{ insetInlineStart: onRuler(cached, scale), width: onRuler(total - cached, scale) }} />
        </>
      ) : <span data-kind={round.assistant ? 'unknown' : 'waiting'} style={{ width: onRuler(total, scale) }} />}
      {before > 0 && before < total && <i data-kind={cacheKnown ? 'cut' : 'rule'} style={{ insetInlineStart: onRuler(before, scale) }} />}
      {before > total && <span data-kind="gone"
        style={{ insetInlineStart: onRuler(total, scale), width: onRuler(before - total, scale) }} />}
    </div>
  );
}

/** Rows keep their open state while results, checks and edits are filled in around them. */
function rowKeys(events: RoundEvent[]) {
  const seen = new Map<string, number>();
  return events.map(event => {
    const id = event.kind + ('tool' in event ? event.tool.proposal?.id ?? event.tool.result?.id
      : 'hook' in event ? event.hook.ruleId : 'change' in event ? event.change.path : 'entry' in event ? event.entry.id : '');
    seen.set(id, (seen.get(id) ?? 0) + 1);
    return id + '#' + seen.get(id);
  });
}

interface RequestProps extends Pick<EventProps, 'progress' | 'modelName' | 'rules' | 'onJump'> {
  n: number;
  round: Round;
  events: RoundEvent[];
  scale?: RulerScale;
  selected: boolean;
  /** Something from the request above went into this one. */
  returned: boolean;
  /** The next request is drawn right below, so the return line has somewhere to go. */
  next: boolean;
  inspected?: RoundEvent;
  inspection?: Inspection;
  onSelect: () => void;
  onOpen: () => void;
}

export function RequestBlock({ n, round, events, scale, selected, returned, next, inspected, inspection, onSelect, onOpen, ...rest }: RequestProps) {
  const t = useT().loopStage;
  const { meter, assistant } = round;
  const before = meter && round.previous?.context ? requestMeter(round.previous).totalTokens : undefined;
  const delta = meter && before ? meter.totalTokens - before : 0;
  const note = !meter ? t.noContext : !assistant ? t.estimated : !meter.cacheKnown ? t.noCache
    : meter.cachedTokens === 0 ? t.reused + ' 0' : '';
  // The growth is written where it starts, unless that would run into the title.
  const flag = meter && scale && before ? Math.min(before, meter.totalTokens) / scale.max : 0;
  const inline = flag < (note ? assistant ? 1 : 0.54 : 0.36);
  const first = next ? events.findIndex(e => wasSent(e, round)) : -1;
  const keys = rowKeys(events);
  return (
    <section className="sv-request" data-testid="model-request" data-selected={selected} aria-label={t.request(n)}>
      {returned && meter && scale && <span className="sv-return" data-testid="return-line" aria-hidden="true"
        style={{ '--end': onRuler(meter.totalTokens, scale) } as CSSProperties} />}
      <button type="button" className="sv-request-head" aria-pressed={selected} title={meter && t.estimate} onClick={onSelect}>
        <span>{t.request(n)}</span>
        {meter && <span className="sv-num">{formatTokensCompact(meter.totalTokens)}</span>}
        {note && <small>{note}</small>}
        {inline && delta !== 0 && <small className="sv-num">{formatTokenDelta(delta)}</small>}
      </button>
      {!inline && delta !== 0 && scale && (
        <span className="sv-request-delta sv-num" data-growth={delta > 0}
          style={{ insetInlineStart: flag * 100 + '%' }}>{formatTokenDelta(delta)}</span>
      )}
      {meter && scale ? <Bar round={round} scale={scale} /> : <hr />}
      <div className="sv-trace">
        {events.map((event, i) => {
          const sent = wasSent(event, round);
          return <EventRow key={keys[i]} {...rest} event={event} round={round} sentTo={sent ? n + 1 : undefined} row={{
            line: first < 0 || i < first ? undefined : i === first ? 'start' : sent ? 'both' : 'pass',
            target: event === inspected ? inspection : undefined, onOpen,
          }} />;
        })}
      </div>
    </section>
  );
}

/** One line for a settled request in a long turn. */
export function FoldedRequest({ n, round, scale, onSelect }: { n: number; round: Round; scale?: RulerScale; onSelect: () => void }) {
  const t = useT().loopStage;
  const calls = round.assistant?.tool_calls ?? [];
  const [first] = calls;
  const same = calls.every(c => c.name === first.name) && ['read', 'write', 'edit'].includes(first?.name);
  return (
    <button type="button" className="sv-request-fold" data-testid="folded-request" onClick={onSelect}>
      <span className="sr-only">{t.request(n)}</span>
      <span className="sv-num" aria-hidden="true">{n}</span>
      <span>{!first ? excerpt(round.assistant?.text) || t.noText
        : calls.length === 1 ? <>{wording(t.verbs, first.name, t.use)} <code className="sv-mono">{describeToolArgs(first.args)}</code></>
          : same ? t.files(wording(t.verbs, first.name, t.use), calls.length) : t.toolCalls(calls.length)}</span>
      {round.meter && <span className="sv-num">{formatTokensCompact(round.meter.totalTokens)}</span>}
      {round.meter && scale && <Bar round={round} scale={scale} />}
    </button>
  );
}
