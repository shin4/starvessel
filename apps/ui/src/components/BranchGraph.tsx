import { useMemo } from 'react';
import { GitBranch } from 'lucide-react';
import type { SessionEntry } from '../core/client';
import type { TurnIndex } from '../core/stream-reducer';
import { useT } from '../i18n';
import { formatTokensCompact } from './context-ruler';
import { requestMeter } from './request-history';
import type { Jump } from './RequestTrace';

/** `branch_label` the daemon writes on every fork. It names nothing, so such a branch gets a letter. */
const UNNAMED_FORK = '对话已分叉，磁盘文件保持原样';

/** One row per turn in the order they were sent, one lane per fork. */
export function branchGraph(entries: SessionEntry[], { branches, nodes, current }: TurnIndex) {
  const usage = new Map<number, { requests: number; tokens: number }>();
  for (const e of entries) {
    const number = nodes.get(e.id)?.number;
    if (!number || e.type !== 'assistant' || e.synthetic || e.peer_track) continue;
    const { requests, tokens } = usage.get(number) ?? { requests: 0, tokens: 0 };
    usage.set(number, { requests: requests + 1, tokens: e.context ? requestMeter(e).totalTokens : tokens });
  }
  // A fork gets a row of its own until its first turn is sent.
  const rows = branches
    .filter(b => b.entry.type === 'user' || !branches.some(o => o.entry.type === 'user' && o.lane === b.lane))
    .map(b => ({ ...b, sent: b.entry.type === 'user', ...(b.entry.type === 'user' ? usage.get(b.number) : undefined) }));
  const lanes = Array.from({ length: Math.max(0, ...branches.map(b => b.lane)) + 1 }, (_, lane) => {
    const own = rows.flatMap((row, i) => row.lane === lane ? [i] : []);
    const fork = branches.find(b => b.lane === lane && b.entry.branch_label)?.entry;
    const user = fork && nodes.get(fork.parent ?? '')?.user;
    const origin = user ? rows.findIndex(row => row.entry.id === user.id) : -1;
    const label = fork?.branch_label;
    return { name: label === UNNAMED_FORK ? undefined : label, origin, from: rows[origin]?.lane ?? 0,
      start: origin < 0 ? own[0] ?? 0 : origin, end: own.at(-1) ?? origin };
  });
  // The part of every lane that belongs to the conversation the model sees now.
  const lineage = new Map<number, number>();
  const tip = rows.findLastIndex(row => row.lane === current.lane);
  for (let lane = current.lane, until = tip; until >= 0; until = lanes[lane].origin, lane = lanes[lane].from) {
    lineage.set(lane, until);
    if (!lane) break;
  }
  return { rows, lanes, lineage, tip };
}

interface Props {
  entries: SessionEntry[];
  turns: TurnIndex;
  selectedTurnIndex: number;
  waiting: boolean;
  running: boolean;
  onFork: () => void;
  onJump: Jump;
}

export function BranchGraph({ entries, turns, selectedTurnIndex, waiting, running, onFork, onJump }: Props) {
  const messages = useT();
  const { porthole: t, loopStage: stage } = messages;
  const { rows, lanes, lineage, tip } = useMemo(() => branchGraph(entries, turns), [entries, turns]);
  const gap = Math.min(24, 96 / Math.max(1, lanes.length - 1));
  const x = (lane: number) => 6 + lane * gap;
  const no = (turn: number) => String(turn).padStart(2, '0');
  const name = (lane: number) => lane ? lanes[lane].name ?? t.branch(lane < 26 ? String.fromCharCode(65 + lane) : String(lane + 1)) : t.original;
  return (
    <>
      <div className="sv-scroll sv-lens-scroll" data-testid="branch-graph">
        <ul className="sv-lane-names">
          {lanes.map((_, lane) => <li key={lane} data-current={lane === turns.current.lane}>{name(lane)}</li>)}
        </ul>
        <ol className="sv-lanes" aria-label={t.forkTreeAria}>
          {rows.map((row, i) => (
            <li key={row.entry.id} style={{ paddingInlineStart: x(lanes.length - 1) + 22 }}>
              {lanes.map(({ start, end, origin, from }, lane) => {
                const seen = lineage.get(lane) ?? -1;
                return (
                  <span key={lane} aria-hidden="true">
                    {i > start && i <= end && <i data-part="up" data-seen={i <= seen} style={{ insetInlineStart: x(lane) }} />}
                    {i >= start && i < end && <i data-part="down" data-seen={i < seen} style={{ insetInlineStart: x(lane) }} />}
                    {lane > 0 && i === origin && <i data-part="fork" data-seen={seen >= 0}
                      style={{ insetInlineStart: x(from), inlineSize: x(lane) - x(from) }} />}
                  </span>
                );
              })}
              <span className="sv-mark" data-kind={i !== tip ? i <= (lineage.get(row.lane) ?? -1) ? 'ink' : undefined
                : waiting ? 'wait' : running ? 'run' : row.sent ? 'ink' : 'todo'}
                style={{ insetInlineStart: x(row.lane) - 3 }} role="img" aria-label={name(row.lane)} />
              <button type="button" data-testid="branch-turn" aria-pressed={row.sent && row.number === selectedTurnIndex}
                onClick={() => onJump(row.user ?? row.entry)}>
                <span className="sv-num">{row.sent ? no(row.number) : ''}</span>
                <span>{row.sent ? row.entry.text : t.noTurnYet}</span>
                <small>
                  {row.sent ? row.requests ? stage.requestCount(row.requests) : '' : t.forkedFrom(no(row.number))}
                  {row.sent && row.tokens ? <span className="sv-num">{formatTokensCompact(row.tokens)}</span> : null}
                  {i === tip && <b>{t.current}</b>}
                </small>
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className="sv-lens-foot">
        <span>{t.forkNote}</span>
        <button type="button" className="sv-link" data-strong="true" data-testid="porthole-fork-btn" title={t.forkTitle} onClick={onFork}>
          <GitBranch size={12} aria-hidden="true" />{t.forkFrom(no(turns.current.number))}
        </button>
      </div>
    </>
  );
}
