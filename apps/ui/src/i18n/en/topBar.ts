import type { Messages } from '../types';

export const topBar: Messages['topBar'] = {
  revealWorkspace: (path: string) => `Reveal ${path} in the file manager`,
  bindHint: 'Bind a local folder to enable workspace file access and tools',
  bind: '+ Bind folder',
  porthole: 'Porthole',
  openPorthole: 'Open Porthole (⌘.)',
  closePorthole: 'Close Porthole (⌘.)',
  openPalette: 'Open command palette (⌘K)',
  palette: 'Command palette (⌘K)',
};
