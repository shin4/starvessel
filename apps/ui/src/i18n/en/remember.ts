import type { Messages } from '../types';

export const remember: Messages['remember'] = {
  title: 'Have AI remember · how it works',
  scopeLabel: 'Scope',
  scope: 'Applies to this session only. The AI keeps it even after a long chat or a history compaction.',
  whereLabel: 'Where',
  whereBefore:
    'Notes set at the start are fixed in the system prefix. Add, edit or remove one mid-session and the change is ',
  whereStrong: 'anchored at the tail of the message stream',
  whereAfter: ' at that point in time, never rewriting history.',
  cacheLabel: 'Cache',
  cache:
    'A frozen prefix plus tail-anchored appends leave the system prompt and the history already sent byte-for-byte unchanged, so the KV cache keeps hitting (faster and cheaper).',
  legendPrefix: 'Prefix',
  legendHistory: 'History, reused from cache',
  legendTail: 'Tail',
};
