import type { Messages } from '../types';

export const markdown: Messages['markdown'] = {
  // Remote images (click-to-load under the strict CSP)
  remoteImage: 'Remote image',
  remoteImageCaption: (host: string, alt: string) => `Remote image (${host})${alt ? ` · ${alt}` : ''}`,
  remoteBlockedByCsp: (host: string) => `Remote image blocked by the strict CSP (${host})`,
  remoteAutoLoadBlocked: (host: string, alt: string) =>
    `Remote image not loaded automatically · ${host}${alt ? ` (${alt})` : ''}`,
  retryRemote: 'Retry loading remote image',
  loadRemote: 'Load remote image',

  // Local workspace assets (sv-asset://)
  outOfScope: 'Out of scope · blocked',
  revealedInFileManager: (path: string) => `Revealed ${path} in the file manager`,
  revealFile: 'Reveal file',
  outOfScopeNote:
    'This path is outside the authorized workspace and the current session’s .blobs/, so the sv-asset:// scope blocked it.',
  assetChannelNote: (url: string) =>
    `Local workspace preview is mapped (${url}); the Tauri host streams it directly at runtime.`,

  // Links and blocked schemes
  unsafeImageScheme: (src: string) => `[Blocked unsafe image scheme: ${src}]`,
  openExternalFailed: 'Could not open the external link',
  blockedLink: (label: string) => `[Blocked link: ${label}]`,
  revealedLocalFile: (href: string) => `Revealed local file: ${href}`,
};
