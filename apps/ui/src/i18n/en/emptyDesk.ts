import type { Messages } from '../types';

export const emptyDesk: Messages['emptyDesk'] = {
  keyConfigured: (n: number) => `${n} set`,
  keyMissing: 'Not set',
  openProject: 'Open project',
  openProjectDesc: 'Read and write a local folder',
  chat: 'Chat only',
  chatDesc: 'No folder access',
  configureKey: 'Set API key',
  configureKeyDesc: 'Kept in the system keychain',
  headline: 'The easiest Agent Harness to understand',
  tagline: 'This is how AI and a Harness get work done. Open the Porthole anytime to see the loop, context, and rules.',
  pledge:
    'No telemetry · no cloud account · no cloud sync. Model requests go to your configured provider. Authorized commands, rules and external agents can also access the network.',
};
