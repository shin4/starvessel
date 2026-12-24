import type { Messages } from '../types';

export const loopStage: Messages['loopStage'] = {
  who: { model: 'Model', you: 'You', vessel: 'StarVessel', rule: 'Rule' },
  marks: { ink: 'Done', run: 'In progress', todo: 'Not started', wait: 'Waiting on you' },
  states: { run: 'Running', todo: 'Waiting' },

  // Turn
  turn: n => `Turn ${n}`,
  prevTurn: 'Previous turn',
  nextTurn: 'Next turn',
  backToCurrent: 'Back to current turn',
  requestCount: n => `${n} model ${n === 1 ? 'request' : 'requests'}`,
  ended: 'Ended',
  stopped: 'Stopped',
  noNext: 'No further reply was recorded.',
  switchedModel: 'Switched to',

  // Requests
  request: n => `Request ${n}`,
  rulerAria: (max, whole) => `Ruler in tokens, 0 to ${max}${whole ? ', the whole window' : ''}`,
  compactAt: percent => `Compacts at ${percent}%`,
  estimated: 'estimated',
  estimate: 'Context is estimated locally. The provider reports cache reads.',
  reused: 'Reused',
  fresh: 'Fresh ≈',
  noCache: 'Cache not reported',
  awaitUsage: 'Usage pending',
  noContext: 'No context recorded for this request',

  // The model
  progress: { waiting: 'Waiting for the model', thinking: 'Thinking', replying: 'Replying' },
  asks: {
    read: 'Asked to read a file', write: 'Asked to write a file', edit: 'Asked to edit a file',
    grep: 'Asked to search contents', find: 'Asked to find files', exec: 'Asked to run a command',
  },
  asksOther: tool => `Asked to use ${tool}`,
  asksMany: n => `Asked for ${n} tool calls`,
  noText: 'Returned no text',
  output: 'Output',
  tokenCount: n => `${n} tokens`,
  thinking: 'Thinking',

  // You
  approve: {
    read: 'OK to read', write: 'OK to write', edit: 'OK to edit',
    grep: 'OK to search', find: 'OK to find', exec: 'OK to run',
  },
  approveOther: tool => `OK to use ${tool}`,
  approveContinue: 'OK to continue',
  approveWhere: 'Confirm above the message box',
  editedArgs: 'Changed the arguments',
  originalArgs: 'Originally',
  skip: 'Skipped',
  steered: text => `Steered: ${text}`,
  followedUp: text => `Followed up: ${text}`,

  // StarVessel
  verbs: { read: 'Read', write: 'Write', edit: 'Edit', grep: 'Search', find: 'Find', exec: 'Run' },
  use: tool => `Use ${tool}`,
  toolFallback: 'Tool',
  lookups: n => `${n} reads and searches`,
  files: (verb, n) => `${verb} ${n} files`,
  toolCalls: n => `${n} tool calls`,
  changed: 'Changed',
  told: text => `Told the model: ${text}`,
  compaction: 'Summarized the earlier conversation',
  preparing: 'Preparing context',

  // Rules
  check: 'Check',
  finalCheck: 'Final check',
  checking: 'Running a check',
  attached: rule => `Included reminder: ${rule}`,
  reminded: rule => `Reminder: ${rule}`,
  moment: 'When',
  exitCode: code => `Exit code ${code}`,
  hintNote: 'The model received a reminder. Check the result to see if it followed it.',

  // Results
  sentTo: n => `Went into request ${n}`,
  unconfirmed: 'No result recorded',
  legacyArgs: 'Only the original request is available. The executed arguments were not recorded.',
  noOutput: 'No output',
  truncated: 'Output truncated',
  diffTruncated: 'Diff preview truncated',
  viewInChat: 'Show in chat',
  inspect: 'Inspect in Porthole',

  // What one request held
  requestContext: n => `Context of request ${n}`,
  contextWindowAria: 'Context window',
  tapeAria: (used, cached) => `${used}% of window used, about ${cached}% of input reused`,
  usedPct: used => `${used}% of window used`,
  windowUsed: 'Window used',
  cachePending: 'The provider reports reuse with its reply',
  cacheUnreported: 'The provider did not report cache reads',
  feedback: 'Feedback',
  skipped: 'Skipped',
  summarized: 'Earlier messages were summarized',
  revealFile: path => `Reveal ${path} in the file manager`,
  midSessionTailNote: 'Mid-session notes append at the end, keeping the prefix intact.',

  // Before the first message
  guide: {
    title: 'No requests yet',
    intro: 'Once you send a message, every round trip between StarVessel and the model is drawn here. How to read it:',
    request: 'One request',
    requestNote: 'Everything sent to the model',
    hatch: 'Hatch is reused cache',
    solid: 'Solid is newly computed',
    model: 'Replies, or asks to use tools',
    you: 'Decide which actions may run',
    vessel: 'Runs them on this computer and collects the results',
    rule: 'Remind, block or check at the moments you set',
    next: 'Next request',
    nextNote: 'Results are added at the end and sent back. This repeats until the model stops asking for tools.',
  },
};
