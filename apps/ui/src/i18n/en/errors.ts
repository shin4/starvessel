import type { Messages } from '../types';

export const errors: Messages['errors'] = {
  fallback: 'The action could not be completed',
  hostMismatch: 'The model provider host or port has changed. Re-authorize it before sending',
  keychain: 'No BYOK API key is set for this model, or the system keychain is unavailable',
  offline: 'The local StarVessel daemon is not connected. Try again shortly or reopen the desktop app',
  busy: 'This session is still running. Press Enter to steer, or Esc Esc to stop',
  unsafeExternalUrl: (protocol: string) => `Only http/https links can be opened externally. Blocked protocol: ${protocol}`,
};
