import type {
  ConfirmRequest, ContextBucketKey, ContextSnapshot, FileChangeItem, HookApplied, SessionEntry, ToolCallItem,
} from '../core/client';
import type { Inspection, TurnIndex } from '../core/stream-reducer';
import type { Messages } from '../i18n';
import { BUCKET_SPEC, extractContextFilePath } from './context-ruler';

interface RuleRecord {
  hook: HookApplied;
  owner?: SessionEntry;
}

/** One model request: the decision it brought back and everything that happened before the next one. */
export interface Round {
  /** Missing while the reply is still on its way. */
  assistant?: SessionEntry;
  /** Steers and feedback that already went into the first request of a turn. */
  before: SessionEntry[];
  results: SessionEntry[];
  /** Steers and feedback recorded after the decision. */
  after: SessionEntry[];
  hooks: RuleRecord[];
  /** What the next request carried from this one. Compaction can drop part of it. */
  sent: SessionEntry[];
  meter?: ReturnType<typeof requestMeter>;
  /** The request before this one on the same branch, possibly in the previous turn. */
  previous?: SessionEntry;
  compacted: boolean;
}

export function requestMeter(entry: SessionEntry) {
  const { buckets, limit_tokens } = entry.context!;
  const totalTokens = buckets.reduce((sum, n) => sum + n, 0);
  // Older JSONL context.cached_tokens came from the preceding call. Only
  // usage on this assistant is a provider reading for this request.
  const cachedTokens = entry.usage?.cached_read ?? 0;
  return { totalTokens, limitTokens: limit_tokens ?? 0, cachedTokens,
    cacheHitRatio: Math.min(1, cachedTokens / Math.max(1, totalTokens)),
    cacheKnown: entry.usage?.cached_read !== undefined };
}

export interface LiveTurn {
  /** The model is answering a request that has no committed entry yet. */
  streaming: boolean;
  /** Tools or a rule command are running. */
  acting: boolean;
  running: boolean;
  pending: ConfirmRequest | null;
  hooks?: HookApplied[];
  context?: ContextSnapshot;
}

/** The latest request on this branch, looking past a turn that has none yet. */
function lastRequest(turns: TurnIndex, entryId: string | null | undefined) {
  let node = turns.nodes.get(entryId ?? '');
  while (node?.user && !node.assistant) node = turns.nodes.get(node.user.parent ?? '');
  return node?.assistant;
}

/** One model decision owns the whole tool batch. Both model and exec stream
 * through temporary assistant entries, so only committed assistants count. */
export function roundsForTurn(entries: SessionEntry[], turns: TurnIndex, turn: number, live?: LiveTurn): Round[] {
  const rounds: Round[] = [];
  let before: SessionEntry[] = [];
  const add = (round: Partial<Round>) => {
    rounds.push({ before, results: [], after: [], hooks: [], sent: [], compacted: false, ...round });
    before = [];
    return rounds.at(-1)!;
  };
  for (const e of entries) {
    if (turns.nodes.get(e.id)?.number !== turn) continue;
    const current = rounds.at(-1);
    if (e.type === 'assistant' && !e.synthetic && !e.peer_track) {
      const previous = lastRequest(turns, e.parent);
      const cut = e.context?.compacted_up_to_id;
      // A next reply alone doesn't prove a result survived compaction.
      if (current && previous === current.assistant && e.context?.limit_tokens) {
        const kept = cut ? entries.findIndex(x => x.id === cut) : -1;
        current.sent = [...current.results, ...current.after].filter(x => entries.indexOf(x) > kept);
      }
      const round = add({ assistant: e, previous, meter: e.context && requestMeter(e),
        compacted: Boolean(cut && previous?.context && cut !== previous.context.compacted_up_to_id) });
      // Checks run after a tool or at stop. When they resume the loop, the
      // daemon commits them on the *next* assistant, alongside its prompt hooks.
      for (const hook of e.hook_applied ?? []) {
        (hook.slot === 'before_prompt' ? round : current ?? round).hooks.push({ hook, owner: e });
      }
    } else if (e.type === 'tool_result') {
      current?.results.push(e);
    } else if (e.type === 'meta') {
      for (const hook of e.hook_applied ?? []) current?.hooks.push({ hook, owner: e });
    } else if (['steer', 'feedback', 'follow_up'].includes(e.type)) {
      (current?.after ?? before).push(e);
    }
  }
  if (!live) return rounds;
  const current = rounds.at(-1);
  if (live.streaming) {
    const previous = turns.current.assistant ?? lastRequest(turns, turns.current.user?.id);
    const meter = live.context?.totalTokens
      ? { ...live.context, cachedTokens: 0, cacheHitRatio: 0, cacheKnown: false } : undefined;
    // The live snapshot carries no compaction mark. Within a turn, only compaction shrinks the input.
    const compacted = Boolean(current && meter && previous?.context
      && meter.totalTokens < requestMeter(previous).totalTokens);
    if (current && meter && !compacted) current.sent = [...current.results, ...current.after];
    add({ previous, meter, compacted });
  }
  for (const hook of live.hooks ?? []) {
    const target = hook.slot === 'before_prompt' ? live.streaming && rounds.at(-1) : current;
    if (target) target.hooks.push({ hook });
  }
  return rounds;
}

export interface ToolStep {
  proposal?: ToolCallItem;
  result?: SessionEntry;
  confirm?: ConfirmRequest;
  state?: 'run' | 'todo';
}

const LOOKUPS = ['read', 'grep', 'find'];

function toolSteps(round: Round, live?: LiveTurn) {
  const calls: ToolStep[] = (round.assistant?.tool_calls ?? []).map(proposal => ({ proposal }));
  for (const result of round.results) {
    const match = calls.find(c => c.proposal?.id === result.call_id && !c.result);
    if (match) match.result = result;
    else calls.push({ result });
  }
  const pending = live?.pending;
  if (pending && pending.toolName !== 'rule') {
    const match = calls.find(c => !c.result && (pending.callId
      ? c.proposal?.id === pending.callId : c.proposal?.name === pending.toolName));
    if (match) match.confirm = pending;
    else calls.push({ confirm: pending });
  }
  if (live && (pending || live.running)) {
    // The daemon checks every call before the first one runs. Then the reads at the
    // front of the queue run together, and everything else one at a time.
    const queue = calls.filter(c => !c.result && !c.confirm);
    const other = queue.findIndex(c => !LOOKUPS.includes(c.proposal?.name ?? ''));
    const active = pending || !live.acting ? 0 : Math.max(1, other < 0 ? queue.length : other);
    queue.forEach((call, i) => { call.state = i < active ? 'run' : 'todo'; });
  }
  return calls;
}

function successfulLookup({ result, proposal }: ToolStep) {
  return result?.ok && result.skipped === false && !result.interrupted && !result.uncertain && !result.changes?.length &&
    !result.executed_call && proposal && LOOKUPS.includes(proposal.name);
}

/** The user changed the arguments: already executed, or waiting for another look. */
function editedArgs({ proposal, result, confirm }: ToolStep) {
  if (result) return Boolean(result.executed_call);
  return Boolean(confirm && proposal && (confirm.toolName === 'exec'
    ? confirm.commandOrPath !== describeToolArgs(proposal.args) : confirm.argsJson !== JSON.stringify(proposal.args)));
}

export type RoundEvent =
  | { kind: 'model' }
  | { kind: 'edited' | 'tool'; tool: ToolStep }
  | { kind: 'lookups'; tools: ToolStep[] }
  | { kind: 'change'; change: FileChangeItem; entry: SessionEntry }
  | { kind: 'reminder' | 'rule'; hook: HookApplied; owner?: SessionEntry; feedback?: SessionEntry }
  | { kind: 'note'; entry: SessionEntry }
  | { kind: 'pause'; confirm: ConfirmRequest }
  | { kind: 'checking' };

/** Everything between one request and the next, in the order the daemon works through it. */
export function roundEvents(round: Round, earlier?: Round, live?: LiveTurn): RoundEvent[] {
  const events: RoundEvent[] = round.before.map(entry => ({ kind: 'note', entry }));
  // The daemon reports prompt rules on every request of a turn. Only a new one is news.
  const seen = new Set(earlier?.hooks.filter(r => r.hook.slot === 'before_prompt').map(r => r.hook.ruleId));
  for (const record of round.hooks) {
    if (record.hook.slot !== 'before_prompt' || seen.has(record.hook.ruleId)) continue;
    seen.add(record.hook.ruleId);
    events.push({ kind: 'reminder', ...record });
  }
  events.push({ kind: 'model' });

  const tools = toolSteps(round, live);
  for (let start = 0; start < tools.length;) {
    let end = start;
    while (end < tools.length && successfulLookup(tools[end])) end++;
    if (end - start >= 3) {
      events.push({ kind: 'lookups', tools: tools.slice(start, end) });
      start = end;
      continue;
    }
    const tool = tools[start++];
    if (editedArgs(tool)) events.push({ kind: 'edited', tool });
    events.push({ kind: 'tool', tool });
  }
  // Earlier sessions may only identify a changed path, without a write or edit call.
  const entry = round.assistant;
  for (const change of entry?.changes ?? []) {
    if (entry && change.source === 'starvessel' && !tools.some(t => t.result?.changes?.some(c => c.path === change.path))) {
      events.push({ kind: 'change', change, entry });
    }
  }

  // A hint, or the output of a failed check, is recorded as the feedback the model gets.
  const feedback = round.after.filter(e => e.type === 'feedback');
  for (const record of round.hooks) {
    const { slot, summary, ruleName } = record.hook;
    if (slot === 'before_prompt') continue;
    const i = feedback.findIndex(e => e.text === summary || e.text?.startsWith('检查 ' + ruleName + ' 退出码 '));
    events.push({ kind: 'rule', ...record, feedback: i < 0 ? undefined : feedback.splice(i, 1)[0] });
  }
  if (live?.pending?.toolName === 'rule') events.push({ kind: 'pause', confirm: live.pending });
  else if (live?.acting && !tools.some(t => t.state === 'run')) events.push({ kind: 'checking' });
  for (const entry of round.after) {
    if (entry.type !== 'feedback' || feedback.includes(entry)) events.push({ kind: 'note', entry });
  }
  return events;
}

/** The recorded entry behind a row, when the next request carried it. */
export function wasSent(event: RoundEvent, round: Round) {
  const records = event.kind === 'tool' ? [event.tool.result] : event.kind === 'lookups' ? event.tools.map(t => t.result)
    : event.kind === 'rule' ? [event.feedback] : event.kind === 'note' ? [event.entry] : [];
  return records.some(e => e && round.sent.includes(e));
}

function matches(event: RoundEvent, round: Round, { entryId, callId, ruleId }: Inspection): boolean {
  if ('hook' in event) {
    return event.owner?.id === entryId && (ruleId ? event.hook.ruleId === ruleId : event.owner.type === 'meta');
  }
  // One entry can hold a rule's record next to a reply and its file changes.
  if (ruleId) return false;
  switch (event.kind) {
    case 'tool':
      return event.tool.result?.id === entryId
        || Boolean(callId) && round.assistant?.id === entryId && event.tool.proposal?.id === callId;
    case 'lookups':
      return event.tools.some(tool => matches({ kind: 'tool', tool }, round, { entryId, callId }));
    case 'change':
    case 'note':
      return event.entry.id === entryId;
    default:
      return false;
  }
}

/** The row for a step picked in the chat. A repeated prompt reminder only has a row where it first appeared. */
export function findInspected(rounds: Round[], events: RoundEvent[][], target: Inspection) {
  const rows = rounds.flatMap((round, index) => events[index].map(event => ({ round, index, event })));
  return rows.find(r => matches(r.event, r.round, target))
    ?? rows.find(r => target.ruleId && 'hook' in r.event && r.event.hook.ruleId === target.ruleId)
    ?? rows.find(r => r.event.kind === 'model' && r.round.assistant?.id === target.entryId);
}

export function formatDurationMs(ms: number) {
  return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms';
}

export function ruleCommand(hook: HookApplied) {
  return hook.argv?.map(arg => arg && !/[\s"'\\]/.test(arg) ? arg : JSON.stringify(arg)).join(' ') || hook.summary;
}

function shownKeys(args: Record<string, unknown>) {
  if (typeof args.pattern === 'string' && typeof args.path === 'string') return ['pattern', 'path'];
  const key = ['command', 'path', 'pattern', 'glob', 'query'].find(k => typeof args[k] === 'string' && args[k]);
  return key ? [key] : [];
}

export function describeToolArgs(args: Record<string, unknown>): string {
  const keys = shownKeys(args);
  if (keys.length) return keys.map(k => args[k]).join(' · ');
  return Object.keys(args).length ? JSON.stringify(args) : '';
}

/** Arguments that `describeToolArgs` leaves out, so nothing the model asked for stays hidden. */
export function otherArgs(args: Record<string, unknown>): string {
  const keys = shownKeys(args);
  const rest = Object.entries(args).filter(([k]) => !keys.includes(k));
  return keys.length && rest.length ? JSON.stringify(Object.fromEntries(rest), null, 2) : '';
}

/** First paragraph of a model message as one plain line. */
export function excerpt(text = '') {
  return text.trim().slice(0, 180).split(/\n\s*\n/, 1)[0].replace(/^#{1,6}\s+/, '').replace(/(\*\*|`)(.+?)\1/g, '$2');
}

export interface RequestContents {
  buckets: { key: ContextBucketKey; tokens: number; delta: number; lines: { text: string; path?: string }[] }[];
  midSessionNotes: boolean;
}

function withDeltas(tokens: number[], lines: RequestContents['buckets'][number]['lines'][], previous?: SessionEntry) {
  return BUCKET_SPEC.map((key, i) => ({ key, tokens: tokens[i], lines: lines[i],
    delta: previous?.context ? tokens[i] - previous.context.buckets[i] : 0 }));
}

/** What the daemon reports for the request it is sending right now. */
export function liveContents(context: ContextSnapshot, entries: SessionEntry[], turns: TurnIndex, previous?: SessionEntry): RequestContents {
  const buckets = BUCKET_SPEC.map(key => context.buckets.find(b => b.key === key));
  return {
    buckets: withDeltas(buckets.map(b => b?.tokens ?? 0), buckets.map(b => (b?.preview ?? []).map(text => ({
      text, path: b?.key === 'files_and_tools' ? extractContextFilePath(text) ?? undefined : undefined,
    }))), previous),
    midSessionNotes: entries.some(e => e.type === 'notes' && e.items?.length && turns.nodes.get(e.id)?.assistant),
  };
}

/** Reuse the prior entries on this branch. No saved copy of the full prompt
 * per request, no later tool result or note in an earlier request. */
export function requestContents(entries: SessionEntry[], entry: SessionEntry, messages: Messages, previous?: SessionEntry): RequestContents {
  const saved = entry.context!;
  const { loopStage: t, turnStream: s } = messages;
  const history: SessionEntry[] = [];
  let parent = entry.parent;
  let summarized = false;
  // Older records have counts but no compaction boundary.
  for (let i = saved.limit_tokens ? entries.indexOf(entry) - 1 : -1; parent && i >= 0; i--) {
    const e = entries[i];
    if (e.id !== parent) continue;
    if (e.id === saved.compacted_up_to_id) {
      summarized = true;
      break;
    }
    history.push(e);
    parent = e.parent;
  }
  const tools: { text: string; path?: string }[] = [];
  const talk = summarized ? [{ text: t.summarized }] : [];
  let replied = summarized;
  let midSessionNotes = false;
  let calls: ToolCallItem[] = [];
  for (const e of history.reverse()) {
    if (replied && e.type === 'notes' && e.items?.some(note => saved.rules_preview?.includes(note))) midSessionNotes = true;
    if (e.type === 'assistant') {
      replied = true;
      calls = e.tool_calls ?? [];
    }
    if (e.type === 'tool_result' && e.call_id) {
      const call = e.executed_call ?? calls.find(c => c.id === e.call_id);
      const name = call?.name ?? e.tool_name ?? t.toolFallback;
      const detail = call && e.skipped !== undefined ? describeToolArgs(call.args) : e.summary ?? '';
      const path = e.skipped === false && ['read', 'write', 'edit'].includes(name) && call?.args.path;
      tools.push({ text: ((e.skipped ? t.skipped + ' · ' : '') + name + ' ' + detail).slice(0, 120),
        path: typeof path === 'string' ? path : undefined });
    } else if (e.text && ['user', 'assistant', 'feedback', 'steer', 'follow_up'].includes(e.type)) {
      const role = e.type === 'user' ? t.who.you : e.type === 'assistant' ? t.who.model
        : e.type === 'steer' ? s.kindSteer : e.type === 'follow_up' ? s.kindFollowUp : t.feedback;
      talk.push({ text: role + ' · ' + e.text.slice(0, 80) });
    }
  }
  const text = (line: string) => ({ text: line });
  return {
    buckets: withDeltas(saved.buckets, [saved.system_preview ? [text(saved.system_preview)] : [],
      (saved.rules_preview ?? []).map(text), tools, talk], previous),
    midSessionNotes,
  };
}
