import type { Messages } from '../types';

export const gauge: Messages['gauge'] = {
  aria: 'Context ruler',
  openLens: 'Open the Lens (⌘.)',
  lens: 'Lens',
  rulerAria: (used: string, limit: string, cachePct: number) =>
    `Context window ruler: ${used} used of ${limit}${cachePct > 0 ? `, ${cachePct}% reused from cache` : ''}`,
  reused: 'Reused',
  fresh: 'Fresh',
  loop: 'Loop',
  loopOfTurn: (turn: string) => `${turn} loop`,
  waiting: 'waiting',
  running: 'running',
  ready: 'Ready',
};
