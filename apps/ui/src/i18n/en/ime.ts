import type { Messages } from '../types';

export const ime: Messages['ime'] = {
  compositionStart: (data: string) => `Composition started "${data}"`,
  candidate: (data: string) => `Candidate "${data}"`,
  committed: (data: string) => `Committed "${data}"`,
  enterBlocked: (reason: string) => `Blocked Enter (${reason})`,
  followUp: '⌘Enter queued a follow-up',
  submit: 'Enter submitted safely',
  simulatedStart: (sample: string) => `[Simulated composition] "${sample}"`,
  simulatedEnd: '[Simulated composition ended]',
};
