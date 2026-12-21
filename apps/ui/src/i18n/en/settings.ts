import type { Messages } from '../types';

export const settings: Messages['settings'] = {
  // Header and navigation
  title: 'Settings',
  escHint: 'Esc to close',
  close: 'Close settings',
  navAria: 'Settings sections',
  pledge: 'No telemetry · no cloud account · no cloud sync.',
  configPathBefore: 'Config is stored as plain text in ',
  configPathAfter: '; keys go only to the system keychain.',

  // Section 1: models and keys
  keysTitle: 'Models & keys',
  keysAria: 'Model credentials and host binding',
  forbiddenGet: 'Warning: keychain.get detected',
  keysNote: 'Kept only in the system keychain · never read back as plain text. The UI sees only a masked hint.',
  localMagpie: 'Local Magpie',
  colProvider: 'Provider',
  colProtocol: 'Protocol',
  colHostKey: 'Bound host · key',
  colAction: 'Status',
  editing: 'Editing',
  configured: 'Set',
  notConfigured: 'Not set',
  apiKeyLabel: (provider: string) => `${provider} API key`,
  apiKeyPlaceholder: 'Enter a new key to update…',
  hostLabel: 'Bound host (re-authorize to change)',
  hostPlaceholder: 'api.deepseek.com or 127.0.0.1:3425',
  hostInvalid: 'Enter a valid host to bind (e.g. api.deepseek.com or 127.0.0.1:3425, without https:// or a path)',
  saved: (host: string) => `Saved to the system keychain and bound to ${host}`,
  saveFailed: 'Could not write to the keychain',
  cleared: (provider: string) => `Removed the ${provider} credential from the system keychain`,
  clearKey: 'Remove this key',
  saveKey: 'Save to keychain',

  // Section 2: external agents
  peersTitle: 'External agents',
  peersAria: 'External agent engines',
  peersNote: 'Local detection only. Starting a delegation from the desktop is not yet supported.',
  peersEmpty: 'No external agents detected',
  peerReady: 'Ready',
  peerMissing: 'Not detected',

  // Section 3: appearance
  themeTitle: 'Appearance',
  themeAria: 'Appearance theme',
  themeLight: 'Paper Light',
  themeDark: 'Carbon Dark',
  themeSystem: 'System',

  // Section 4: language
  languageTitle: 'Language',
  languageAria: 'Interface language',
  languageNote: 'Switches the interface text only. Errors and rule reminders from the local daemon are still in Chinese for now.',
  languageSystem: 'System',
};
