import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpLeft, ChevronDown, ChevronRight } from 'lucide-react';
import type { HookApplied, SessionEntry, ToolCallItem } from '../core/client';
import { isAskModeCommand, type Inspection } from '../core/stream-reducer';
import { useT, type Messages } from '../i18n';
import { describeToolArgs, formatDurationMs, matchesInspection, ruleCommand, type TurnAction } from './request-history';

type Jump = (entry: SessionEntry, hookId?: string) => void;

/** Reveal the newly opened section together with its trigger, without stealing focus. */
export function revealDetails(node: HTMLElement | null) {
  node?.parentElement?.scrollIntoView?.({ block: 'nearest' });
}

interface StepProps {
  label: string;
  summary?: string;
  status?: string;
  note?: string;
  waiting?: boolean;
  code?: boolean;
  target?: Inspection;
  testId?: string;
  locate?: () => void;
  children?: () => ReactNode;
}

/** Keep large outputs out of the DOM until the user actually inspects a step. */
export function Step({ label, summary, status, note, waiting, code, target, testId, locate, children }: StepProps) {
  const t = useT().loopStage;
  const [expanded, setExpanded] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!target) return;
    setExpanded(true);
    button.current?.focus({ preventScroll: true });
    button.current?.scrollIntoView?.({ block: 'nearest' });
  }, [target]);
  return (
    <div className="sv-turn-step" data-wait={waiting}>
      <button ref={button} type="button" className="sv-trace-row" data-testid={testId ?? 'inspect-execution'}
        disabled={!children && !locate} aria-expanded={children ? expanded : undefined} title={locate && t.viewInChat}
        onClick={locate ?? (() => setExpanded(!expanded))}>
        <span className="sv-trace-label">{label}</span>
        {status && <span className="sv-trace-status">{status}</span>}
        {children && (expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
        {locate && <ArrowUpLeft size={14} aria-label={t.viewInChat} />}
        {summary && !expanded && <span className={code ? 'sv-trace-summary sv-mono' : 'sv-trace-summary'} title={summary}>{summary}</span>}
        {note && <span className="sv-trace-note">{note}</span>}
      </button>
      {expanded && children && <div ref={revealDetails} className="sv-trace-detail" data-testid="execution-detail">{children()}</div>}
    </div>
  );
}

export function InChat({ entry, hookId, onJump }: { entry?: SessionEntry; hookId?: string; onJump?: Jump }) {
  const t = useT().loopStage;
  return entry && onJump ? (
    <button className="sv-link inline-flex items-center gap-1" type="button" onClick={() => onJump(entry, hookId)}>
      <ArrowUpLeft size={12} aria-hidden="true" />{t.viewInChat}
    </button>
  ) : null;
}

function callText({ name, args }: ToolCallItem) {
  if (name !== 'exec' || typeof args.command !== 'string') return name + ' ' + JSON.stringify(args, null, 2);
  const { command, ...options } = args;
  return Object.keys(options).length ? command + '\n' + JSON.stringify(options, null, 2) : command;
}

function resultStatus(result: SessionEntry, { turnStream: s, loopStage: t }: Messages) {
  if (result.uncertain) return s.uncertain;
  if (result.interrupted) return s.interrupted;
  if (result.skipped) return t.skipped;
  if (result.ok === undefined) return t.unconfirmed;
  if (result.changes?.some(change => change.reverted)) return s.reverted;
  return result.ok ? t.passed : s.failed;
}

export function RuleTrace({ hook, owner, target, onJump }: {
  hook: HookApplied; owner?: SessionEntry; target?: Inspection; onJump?: Jump;
}) {
  const { loopStage: t, porthole, turnStream } = useT();
  const run = hook.kind === 'run';
  const attached = hook.slot === 'before_prompt';
  const status = run && hook.exitCode !== undefined ? hook.exitCode === 0 ? t.passed : turnStream.failed
    : attached ? t.sentHint : porthole.slotShort[hook.slot];
  return (
    <Step label={run ? t.ruleRun : t.ruleReminder} summary={hook.ruleName} status={status} target={target}>
      {() => (
        <>
          <span>{hook.ruleName} · {porthole.slotShort[hook.slot]}</span>
          {(hook.argv || hook.summary) && <pre>{run ? ruleCommand(hook) : hook.summary}</pre>}
          {hook.exitCode !== undefined && <p>{t.exitCode(hook.exitCode)}{hook.durationMs !== undefined && ' · ' + formatDurationMs(hook.durationMs)}</p>}
          {attached && <p>{t.hintNote}</p>}
          <InChat entry={owner} hookId={hook.ruleId} onJump={onJump} />
        </>
      )}
    </Step>
  );
}

function Action({ action, running, target, onJump }: {
  action: TurnAction; running: boolean; target?: Inspection; onJump?: Jump;
}) {
  const messages = useT();
  const { loopStage: t, turnStream: s } = messages;
  if (action.kind === 'rule') return <RuleTrace {...action} target={target} onJump={onJump} />;
  if (action.kind === 'steer') return (
    <Step label={s.kindSteer} summary={action.entry.text} target={target}>
      {() => <><p>{action.entry.text}</p><InChat entry={action.entry} onJump={onJump} /></>}
    </Step>
  );
  if (action.kind === 'change') {
    const { change, entry } = action;
    return (
      <Step label={t.changed} summary={change.path} target={target}
        status={change.reverted ? s.reverted : '+' + change.added + ' −' + change.removed}>
        {() => <><pre>{change.path}</pre>{change.diffPreview && <pre>{change.diffPreview}</pre>}<InChat entry={entry} onJump={onJump} /></>}
      </Step>
    );
  }

  const { tool: { proposal, confirm, result }, request } = action;
  const actual = result?.executed_call;
  const call = actual ?? proposal;
  const name = call?.name ?? confirm?.toolName ?? result?.tool_name ?? t.toolFallback;
  const recorded = result && !result.interrupted && !result.uncertain && result.ok !== undefined;
  const legacy = recorded && !actual && result.skipped === undefined;
  const executed = recorded && !legacy && !result.skipped;
  const status = result ? resultStatus(result, messages) : confirm ? t.waiting : running ? t.pendingTool : t.unconfirmed;
  const proposed = proposal && describeToolArgs(proposal.args);
  const revised = confirm && proposal && (name === 'exec' ? confirm.commandOrPath !== proposed
    : confirm.argsJson !== JSON.stringify(proposal.args));
  const summary = confirm?.commandOrPath || (!legacy && call && describeToolArgs(call.args)) || result?.summary;

  return (
    <Step code label={Object.hasOwn(t.tools, name) ? t.tools[name as keyof typeof t.tools] : name}
      summary={summary} status={actual ? t.edited + ' · ' + status : status}
      waiting={Boolean(confirm)} note={confirm && isAskModeCommand(confirm) ? t.askCommand : confirm?.reason} target={target}>
      {() => (
        <>
          {proposal && (!executed || actual) && !confirm && <><span>{t.original}</span><pre>{callText(proposal)}</pre></>}
          {legacy && proposal && <p>{t.legacyArgs}</p>}
          {confirm && <>
            {revised && <><span>{t.original}</span><pre>{callText(proposal)}</pre></>}
            <span>{revised ? t.revised : t.proposal}</span>
            <pre>{name === 'exec' ? confirm.commandOrPath : name + ' ' + confirm.argsJson}</pre>
          </>}
          {executed && call && <>
            <span>{actual ? t.actual : t.executed}{result.duration_ms !== undefined && ' · ' + formatDurationMs(result.duration_ms)}</span>
            <pre>{callText(call)}</pre>
          </>}
          {result && <>
            <span>{result.skipped ? t.skipReason : t.result}{result.blob && ' · ' + (['edit', 'write'].includes(name) ? t.diffTruncated : t.truncated)}</span>
            <pre>{[result.summary, result.output !== result.summary && result.output].filter(Boolean).join('\n') || t.noOutput}</pre>
            {request.returned && <p>{result.skipped ? t.skipReturned : t.returned}</p>}
          </>}
          <InChat entry={result ?? request.assistant} onJump={onJump} />
        </>
      )}
    </Step>
  );
}

function successfulLookup(action: TurnAction) {
  if (action.kind !== 'tool') return false;
  const { result, proposal } = action.tool;
  return result?.ok && result.skipped === false && !result.interrupted && !result.uncertain && !result.changes?.length &&
    !result.executed_call && proposal && ['read', 'grep', 'find'].includes(proposal.name);
}

export function RequestTrace({ actions, running, inspection, onJump }: {
  actions: TurnAction[]; running: boolean; inspection?: Inspection; onJump?: Jump;
}) {
  const t = useT().loopStage;
  const selected = inspection && actions.find(a => matchesInspection(a, inspection));
  const row = (action: TurnAction, i: number) => {
    const id = action.kind === 'tool' ? action.request.assistant?.id + '/' + (action.tool.proposal?.id ?? action.tool.result?.id)
      : action.kind === 'rule' ? action.owner?.id + '/' + action.hook.ruleId : action.entry.id;
    return <Action key={i + ':' + id} action={action} running={running}
      target={action === selected ? inspection : undefined} onJump={onJump} />;
  };
  const rows = [];
  for (let start = 0; start < actions.length;) {
    let end = start;
    while (end < actions.length && successfulLookup(actions[end])) end++;
    if (end - start < 3) {
      rows.push(row(actions[start], start));
      start++;
      continue;
    }
    const group = actions.slice(start, end);
    rows.push(<Step key={'reads-' + start} label={t.lookups} status={t.times(group.length)}
      target={selected && group.includes(selected) ? inspection : undefined}>
      {() => group.map(row)}
    </Step>);
    start = end;
  }
  return <div data-testid="request-trace">{rows}</div>;
}
