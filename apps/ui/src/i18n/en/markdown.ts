import type { Messages } from '../types';

export const markdown: Messages['markdown'] = {
  remoteAutoLoadBlocked: (host: string, alt: string) =>
    `Remote image not loaded automatically · ${host}${alt ? ` (${alt})` : ''}`,
  openRemote: 'Open in browser',

  revealFile: (path: string) => `Reveal ${path} in the file manager`,
  revealFailed: (path: string) => `Could not locate file: ${path}`,

  // Links and blocked schemes
  unsafeImageScheme: (src: string) => `[Blocked unsafe image scheme: ${src}]`,
  openExternalFailed: 'Could not open the external link',
  blockedLink: (label: string) => `[Blocked link: ${label}]`,
  revealedLocalFile: (href: string) => `Revealed local file: ${href}`,
};
