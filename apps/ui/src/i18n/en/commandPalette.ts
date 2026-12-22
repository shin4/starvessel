import type { Messages } from '../types';

export const commandPalette: Messages['commandPalette'] = {
  switchModel: 'Switch model',
  closePorthole: 'Close Porthole',
  openPorthole: 'Open Porthole (loop and context)',
  toLightTheme: 'Switch to Paper Light',
  toDarkTheme: 'Switch to Carbon Dark',
  closeSpike: 'Close the M0-1 verification bench',
  openSpike: 'Open the M0-1 verification bench (FPS / IME / CSP)',
  newWorkspace: 'Open a local workspace folder as a new session',
  newChat: 'New chat-only session (no local write access)',
  fork: 'Fork from the current turn to try a new idea (files on disk unchanged)',
  openRules: 'Open rules (5 checkpoints)',
  openSettings: 'Open settings (keys and external agents)',
  groups: {
    view: 'View',
    appearance: 'Appearance',
    verify: 'Verification',
    session: 'Session',
    rules: 'Rules',
    settings: 'Settings',
  },
  title: 'Command palette',
  searchLabel: 'Search commands',
  placeholder: 'Type a command or switch views…',
  empty: 'No matching commands',
};
