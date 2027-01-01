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
  colHostKey: 'Service host · key',
  colAction: 'Status',
  editing: 'Editing',
  configured: 'Key saved',
  notConfigured: 'Not set',
  apiKeyLabel: (provider: string) => `${provider} API key`,
  apiKeyPlaceholder: 'Enter a new key to update…',
  baseUrlLabel: (provider: string) => `${provider} Base URL`,
  invalidUrl: 'Enter a full HTTP or HTTPS URL without credentials, a query string or a fragment.',
  httpsNote: 'This address uses HTTPS. No HTTP permission is needed.',
  localNote: 'Local loopback addresses can use HTTP without extra permission.',
  blockedNote: 'Use HTTPS for this address. HTTP is limited to loopback and private IPs.',
  bindingNote: (host: string) => `New keys bind to ${host}. Re-enter your key after changing the host or port.`,
  endpointSaved: (provider: string) => `Saved connection settings for ${provider}`,
  endpointFailed: 'Connection settings were not saved. Check providers.toml and reopen Settings.',
  keyFailed: 'Connection settings were saved, but the key could not be stored. Try saving the key again.',
  saved: (host: string) => `Saved to the system keychain and bound to ${host}`,
  saveFailed: 'Could not write to the keychain',
  cleared: (provider: string) => `Removed the ${provider} credential from the system keychain`,
  clearKey: 'Remove this key',
  saveSettings: 'Save settings',
  lanHttp: 'Allow unencrypted HTTP on the LAN',
  lanHttpNote: (host: string) => `Only enable this on a trusted network. HTTP sends your key and content to ${host} in cleartext. When off, requests are blocked.`,

  // Section 2: appearance
  themeTitle: 'Appearance',
  themeAria: 'Appearance theme',
  themeLight: 'Paper Light',
  themeDark: 'Carbon Dark',
  themeSystem: 'System',

  // Section 3: language
  languageTitle: 'Language',
  languageAria: 'Interface language',
  languageNote: 'Switches the interface text only. Errors and rule reminders from the local daemon are still in Chinese for now.',
  languageSystem: 'System',
};
