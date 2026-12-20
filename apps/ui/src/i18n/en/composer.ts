import type { Messages } from '../types';

export const composer: Messages['composer'] = {
  /** Default reason written back to the context when the user skips a step without typing one. */
  skipDefaultReason: 'Skip this step for now',

  // Textarea placeholder
  placeholderRunning: 'Type to steer, ⌘Enter to queue…',
  placeholderContinue: 'Continue the conversation…',
  placeholderNew: 'Type a message…',

  // Error strip
  error: 'Error',
  reauthorizeHost: 'Re-authorize host',
  goSetKey: 'Set API key',
  retryConnection: 'Retry connection',
  dismissError: 'Dismiss error',

  // 40px IME confirmation bar
  composingWaiting: 'Composing · waiting on you',
  confirmAfterCommit: 'Confirm after composing',

  // Full confirmation
  confirmAria: 'Confirm action',
  configGuard: 'Config guard',
  waiting: 'Waiting on you',
  cancelEdit: 'Cancel edit',
  recheckAndRun: 'Re-check and run',
  cancelSkipAria: 'Cancel skip',
  cancel: 'Cancel',
  confirmSkip: 'Confirm skip',
  skip: 'Skip',
  editArgs: 'Edit args',
  alwaysAllowHere: 'Always allow in this folder',
  run: 'Run',
  editArgsLabel: 'Edit the arguments (re-verified against PathFacts and the rules once you confirm):',
  skipReasonLabel: 'Reason for skipping',
  skipReasonPlaceholder: 'Say why (written back to the context so the model can adjust)',

  // Input and footer
  inputLabel: 'Send StarVessel an instruction, steer while it runs, or queue a follow-up',
  imeGuard: 'IME composing · Enter guarded',
  bindFolder: 'Bind folder',
  remember: 'Have AI remember',
  helpAria: 'Shortcuts and input help',
  helpLine: (isRunning: boolean) => `Enter ${isRunning ? 'steer' : 'send'} · ⌘Enter queue · Esc Esc stop`,
  helpSend: 'send / steer while running',
  helpQueue: 'queue a follow-up',
  helpNewline: 'new line',
  helpStop: 'stop',
  stopTitle: 'Stop gracefully (Esc Esc)',
  stop: 'Stop',
  queueTitle: 'Continue automatically after this turn ends (⌘Enter)',
  queue: 'Queue',
  steer: 'Steer',
  send: 'Send',
};
