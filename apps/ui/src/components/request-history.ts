import type { ConfirmRequest, ContextSnapshot, FileChangeItem, HookApplied, SessionEntry, ToolCallItem } from '../core/client';
import type { Inspection, TurnIndex } from '../core/stream-reducer';
import type { Messages } from '../i18n';
import { BUCKET_SPEC } from './context-ruler';

export interface RequestStep {
  assistant?: SessionEntry;
  inputs: SessionEntry[];
  results: SessionEntry[];
  returned?: boolean;
  hooks: { hook: HookApplied; owner?: SessionEntry }[];
}

function step(inputs: SessionEntry[], assistant?: SessionEntry): RequestStep {
  return { assistant, inputs, results: [], hooks: [] };
}

/** One model decision owns the whole tool batch. Both model and exec stream
 * through temporary assistant entries, so only committed assistants count. */
export function requestsForTurn(
  entries: SessionEntry[], turns: TurnIndex, turn: number, streaming = false, pendingHooks: HookApplied[] = [],
) {
  const steps: RequestStep[] = [];
  let inputs: SessionEntry[] = [];
  let current: RequestStep | undefined;
  for (const e of entries) {
    if (turns.nodes.get(e.id)?.number !== turn) continue;
    if (e.type === 'assistant' && !e.synthetic && !e.peer_track) {
      const previous = current;
      if (previous?.results.length && e.context?.limit_tokens) {
        // A next reply alone doesn't prove a result survived compaction.
        const cut = e.context.compacted_up_to_id;
        const prior = turns.nodes.get(e.parent ?? '')?.assistant;
        previous.returned = prior === previous.assistant && (!cut || turns.nodes.get(cut)?.assistant !== prior);
      }
      current = step(inputs, e);
      steps.push(current);
      inputs = [];
      // Checks run after a tool or at stop. When they resume the loop, the
      // daemon commits them on the *next* assistant, alongside its prompt hooks.
      for (const hook of e.hook_applied ?? []) {
        const target = hook.slot === 'before_prompt' ? current : previous ?? current;
        target.hooks.push({ hook, owner: e });
      }
    } else if (e.type === 'tool_result') {
      current?.results.push(e);
    } else if (e.type === 'meta') {
      for (const hook of e.hook_applied ?? []) current?.hooks.push({ hook, owner: e });
    } else if (['user', 'steer', 'feedback', 'follow_up'].includes(e.type)) {
      inputs.push(e);
    }
  }
  if (streaming) steps.push(step(inputs));
  if (turn === turns.current.number) {
    for (const hook of pendingHooks) {
      const target = hook.slot === 'before_prompt' ? streaming && steps.at(-1) : current;
      if (target) target.hooks.push({ hook });
    }
  }
  return steps;
}

export function requestIndex(steps: RequestStep[], entryId?: string) {
  if (entryId) {
    const found = steps.findIndex(s => s.assistant?.id === entryId || s.results.some(e => e.id === entryId)
      || s.inputs.some(e => e.id === entryId) || s.hooks.some(h => h.owner?.type === 'meta' && h.owner.id === entryId));
    if (found >= 0) return found;
  }
  return Math.max(0, steps.length - 1);
}

export interface ToolStep {
  proposal?: ToolCallItem;
  result?: SessionEntry;
  confirm?: ConfirmRequest;
}

export function toolSteps(request: RequestStep, pending: ConfirmRequest | null) {
  const calls: ToolStep[] = (request.assistant?.tool_calls ?? []).map(proposal => ({ proposal }));
  for (const result of request.results) {
    const match = calls.find(c => c.proposal?.id === result.call_id && !c.result);
    if (match) match.result = result;
    else calls.push({ result });
  }
  if (pending && pending.toolName !== 'rule') {
    const match = calls.find(c => !c.result && (pending.callId
      ? c.proposal?.id === pending.callId : c.proposal?.name === pending.toolName));
    if (match) match.confirm = pending;
    else calls.push({ confirm: pending });
  }
  return calls;
}

export type TurnAction =
  | { kind: 'tool'; tool: ToolStep; request: RequestStep }
  | { kind: 'rule'; hook: HookApplied; owner?: SessionEntry }
  | { kind: 'change'; change: FileChangeItem; entry: SessionEntry }
  | { kind: 'steer'; entry: SessionEntry };

/** Keep all decisions in the user's turn, including earlier results after a text-only reply. */
export function turnActions(steps: RequestStep[], pending: ConfirmRequest | null) {
  const actions: TurnAction[] = [];
  for (const request of steps) {
    for (const entry of request.inputs) {
      if (entry.type === 'steer') actions.push({ kind: 'steer', entry });
    }
    for (const event of request.hooks) {
      if (event.hook.slot === 'before_prompt') actions.push({ kind: 'rule', ...event });
    }
    const tools = toolSteps(request, request === steps.at(-1) ? pending : null);
    for (const tool of tools) actions.push({ kind: 'tool', tool, request });
    // Earlier sessions may only identify a changed path, without a write or edit call.
    const entry = request.assistant;
    for (const change of entry?.changes ?? []) {
      if (entry && change.source === 'starvessel' && !tools.some(t => t.result?.changes?.some(c => c.path === change.path))) {
        actions.push({ kind: 'change', change, entry });
      }
    }
    for (const event of request.hooks) {
      if (event.hook.slot !== 'before_prompt') actions.push({ kind: 'rule', ...event });
    }
  }
  return actions;
}

export function matchesInspection(action: TurnAction, target: Inspection) {
  if (action.kind === 'rule') return action.owner?.id === target.entryId &&
    !target.callId && (!target.ruleId || action.hook.ruleId === target.ruleId);
  if (action.kind === 'tool') return action.tool.result?.id === target.entryId ||
    (action.request.assistant?.id === target.entryId && action.tool.proposal?.id === target.callId && !target.ruleId);
  return action.entry.id === target.entryId && !target.ruleId && !target.callId;
}

export function formatDurationMs(ms: number) {
  return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms';
}

export function ruleCommand(hook: HookApplied) {
  return hook.argv?.map(arg => arg && !/[\s"'\\]/.test(arg) ? arg : JSON.stringify(arg)).join(' ') || hook.summary;
}

export function describeToolArgs(args: Record<string, unknown>): string {
  if (typeof args.pattern === 'string' && typeof args.path === 'string') return args.pattern + ' · ' + args.path;
  for (const key of ['command', 'path', 'pattern', 'glob', 'query']) {
    const v = args[key];
    if (typeof v === 'string' && v) return v;
  }
  return Object.keys(args).length ? JSON.stringify(args) : '';
}

export function requestMeter(entry: SessionEntry) {
  const { buckets, limit_tokens } = entry.context!;
  const totalTokens = buckets.reduce((sum, n) => sum + n, 0);
  // Older JSONL context.cached_tokens came from the preceding call. Only
  // usage on this assistant is a provider reading for this request.
  const cachedTokens = entry.usage?.cached_read ?? 0;
  return { totalTokens, limitTokens: limit_tokens ?? 0, cachedTokens,
    cacheHitRatio: Math.min(1, cachedTokens / Math.max(1, totalTokens)) };
}

export interface RequestSnapshot extends ContextSnapshot {
  filePaths?: (string | undefined)[];
  midSessionNotes?: boolean;
  mainSource?: string;
}

/** Reuse the prior entries on this branch. No saved copy of the full prompt
 * per request, no later tool result or note in an earlier request. */
export function requestContext(
  entries: SessionEntry[], entry: SessionEntry, messages: Messages,
): RequestSnapshot {
  const saved = entry.context!;
  const t = messages.loopStage;
  const history: SessionEntry[] = [];
  let parent = entry.parent;
  let previous: SessionEntry | undefined;
  let summarized = false;
  for (let i = entries.indexOf(entry) - 1; parent && i >= 0; i--) {
    const e = entries[i];
    if (e.id !== parent) continue;
    if (e.type === 'assistant' && !e.synthetic && !e.peer_track) previous ??= e;
    if (e.id === saved.compacted_up_to_id) summarized = true;
    if (summarized && previous) break;
    // Older records have counts but no compaction boundary.
    if (!summarized && saved.limit_tokens) history.push(e);
    parent = e.parent;
  }
  const previews: string[][] = [saved.system_preview ? [saved.system_preview] : [], saved.rules_preview ?? [], [], []];
  if (summarized) previews[3].push(t.summarized);
  const filePaths: (string | undefined)[] = [];
  let afterReply = summarized;
  let midSessionNotes = false;
  let calls: ToolCallItem[] = [];
  let newItems: string[] = [];
  let lastToolSource: string | undefined;
  const additions = new Set<string>();
  for (const e of history.reverse()) {
    if (afterReply && e.type === 'notes' && e.items?.some(note => saved.rules_preview?.includes(note))) midSessionNotes = true;
    if (e.type === 'assistant') {
      afterReply = true;
      calls = e.tool_calls ?? [];
      if (e === previous) {
        newItems = [];
        additions.clear();
      }
    }
    if (e.type === 'tool_result' && e.call_id) {
      const call = e.executed_call ?? calls.find(c => c.id === e.call_id);
      const name = call?.name ?? e.tool_name ?? t.toolFallback;
      const detail = call && e.skipped !== undefined ? describeToolArgs(call.args) : e.summary ?? '';
      const label = ((e.skipped ? t.skipped + ' · ' : '') + name + ' ' + detail).slice(0, 120);
      previews[2].push(label);
      const path = e.skipped === false && ['read', 'write', 'edit'].includes(name) && call?.args.path;
      filePaths.push(typeof path === 'string' ? path : undefined);
      lastToolSource = typeof path === 'string' ? path : name === 'exec' && e.skipped === false ? t.commandOutput : undefined;
      newItems.push(label);
    } else if (e.text && ['user', 'assistant', 'feedback', 'steer', 'follow_up'].includes(e.type)) {
      const role = e.type === 'user' ? t.you : e.type === 'assistant' ? t.model
        : e.type === 'steer' ? messages.turnStream.kindSteer : e.type === 'follow_up' ? messages.turnStream.kindFollowUp : t.feedback;
      previews[3].push(role + ' · ' + e.text.slice(0, 80));
      if (e.type === 'steer' || e.type === 'feedback') additions.add(role);
    }
  }
  const buckets = BUCKET_SPEC.map((key, i) => ({
    key, label: messages.common.buckets[key], tokens: saved.buckets[i], preview: previews[i],
    detailCount: i === 1 ? previews[i].length : undefined,
  }));
  const prior = previous?.context;
  let mainSource: string | undefined;
  const growth = prior ? buckets.reduce((sum, b, i) => sum + Math.max(0, b.tokens - prior.buckets[i]), 0) : 0;
  const turnDeltas = prior ? buckets.flatMap((b, i) => {
    const tokensDelta = b.tokens - prior.buckets[i];
    if (!tokensDelta) return [];
    // Only name a specific source when it accounts for most of the growth.
    if (tokensDelta > growth / 2) {
      mainSource = i === 2 && newItems.length === 1 ? lastToolSource ?? b.label : b.label;
    }
    const compacted = summarized && prior.compacted_up_to_id !== saved.compacted_up_to_id;
    const label = compacted && tokensDelta < 0 ? t.compacted(b.label)
      : i === 2 && newItems.length ? newItems.join(' · ')
      : i === 3 && additions.size ? [b.label, ...additions].join(' · ') : b.label;
    return [{ label, tokensDelta }];
  }) : [];
  return { ...requestMeter(entry), buckets, turnDeltas, filePaths, midSessionNotes, mainSource };
}
