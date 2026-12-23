import type { Messages } from '../types';

export const turnStream: Messages['turnStream'] = {
  // External agent usage
  usageExact: (input: string, output: string) => `${input} in · ${output} out tokens`,
  usageSubscription: (label: string) => `Billed by an external subscription (${label})`,
  usageUnknown: 'Not reported by the external engine (not shown as $0)',
  usage: (text: string) => `Usage: ${text}`,

  // Step-row kinds (52px column)
  kindRule: 'Rule',
  kindHint: 'Hint',
  kindProgress: 'Status',
  kindRequest: 'Request',
  kindLog: 'Log',
  kindExternal: 'External',
  kindSteer: 'Steer',
  interruptedInput: 'Unsent',
  cancelledInput: 'Canceled',
  recoverInput: 'Restore to draft',
  kindQueued: 'Queued',
  kindThinking: 'Thinking',
  toolFallback: 'tool',

  // Collapsed routine process summary
  processTools: (n: number) => `${n} ${n === 1 ? 'tool step' : 'tool steps'}`,
  processRuleRun: (cmd: string) => `Ran ${cmd}`,
  processRuleHints: (n: number) => `${n} ${n === 1 ? 'rule reminder' : 'rule reminders'}`,

  // External agent sub-track
  peerRunning: (elapsed: string) => `Running ${elapsed}`,
  peerWaiting: (elapsed: string) => `Waiting on you ${elapsed}`,
  peerDone: 'Done',
  peerStopped: 'Stopped',
  peerTrackAria: (name: string) => `${name} external agent sub-track`,
  externalAgent: 'External agent',
  collapse: 'Collapse',
  expand: 'Expand',
  stop: 'Stop',
  handle: 'Review ↵',

  // File changes
  originExecAndPeer: 'exec and an external agent',
  originPeer: 'an external agent',
  reverted: 'Undone',
  undo: 'Undo',
  externalNote: (origin: string) => `by ${origin} · cannot be undone`,
  list: 'List',
  gitDiffHint: 'Run git diff in a terminal to review changes made by external commands',
  externalListItem: (path: string, fromPeer: boolean) => `${path} (${fromPeer ? 'external agent' : 'exec'})`,

  // “Have AI remember” notes bar
  notesAria: 'Have AI remember (this session only)',
  notesTitle: 'Have AI remember:',
  editNoteLabel: 'Edit a “Have AI remember” note',
  editNoteTitle: 'Click to edit this note',
  removeNote: (item: string) => `Remove note ${item}`,
  newNoteLabel: 'Add a “Have AI remember” note',
  notePlaceholder: 'e.g. keep existing type signatures in the output (this session only)',
  add: 'Add',
  addNote: 'Add note',

  // Undo report
  undoReportAria: 'Undo result details',
  undoReportTitle: 'Undone (only .undo backups were restored)',
  restoredFiles: (count: number) => `Restored in one click (${count} ${count === 1 ? 'file' : 'files'})`,
  skippedExternal: (count: number) => `External changes left as they are (${count})`,
  none: 'none',
  closeUndoReport: 'Close undo report',

  // Turns
  selectTurn: (turn: string) => `Select turn ${turn} to view its context`,
  forkTitle: 'Fork here to try a new idea (forks the conversation; files on disk stay as they are)',
  fork: 'Fork',
  saveAsRule: 'Save as rule',

  // Tool results
  interrupted: 'Interrupted',
  uncertain: 'Result uncertain',
  failed: 'Failed',
  blobRevealed: (target: string) => `Revealed the spilled output file: ${target}`,
  blobRevealFailed: 'Could not reveal the spilled output file',
  fullOutput: 'Full output',

  // Thinking and streaming
  thoughtSummary: (chars: number) => `Summary · ${chars} chars`,
  generating: 'Generating…',
  generatingPrefix: 'Generating · ',
  backToLatest: 'Back to latest',
};
