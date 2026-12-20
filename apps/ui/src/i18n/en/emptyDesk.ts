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
  headline: 'A local, see-through workbench',
  tagline: 'The easiest Agent Harness to understand. This is how AI and a Harness get work done.',
  pledge:
    'No telemetry · no cloud account · no cloud sync. Conversations and code go only to the model providers you configure.',
};
