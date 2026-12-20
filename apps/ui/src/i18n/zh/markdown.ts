export const markdown = {
  // Remote images (click-to-load under the strict CSP)
  remoteImage: '远程图片',
  remoteImageCaption: (host: string, alt: string) => `远程图片（${host}）${alt ? ` · ${alt}` : ''}`,
  remoteBlockedByCsp: (host: string) => `远程图片已被严格 CSP 策略拦截（${host}）`,
  remoteAutoLoadBlocked: (host: string, alt: string) =>
    `已拦截远程图片自动加载 · ${host}${alt ? `（${alt}）` : ''}`,
  retryRemote: '重试加载远程图片',
  loadRemote: '点击加载远程图片',

  // Local workspace assets (sv-asset://)
  outOfScope: '越界已拦截',
  revealedInFileManager: (path: string) => `已在文件管理器定位 ${path}`,
  revealFile: '定位文件',
  outOfScopeNote: '路径超出已授权工作区与当前会话 .blobs/，已被 sv-asset:// 域隔离拦截。',
  assetChannelNote: (url: string) => `本地工作区预览通道已映射（${url}），Tauri 宿主运行时直接流式读取。`,

  // Links and blocked schemes
  unsafeImageScheme: (src: string) => `[已拦截不安全图片协议: ${src}]`,
  openExternalFailed: '外部链接打开失败',
  blockedLink: (label: string) => `[已拦截链接: ${label}]`,
  revealedLocalFile: (href: string) => `已定位本地文件：${href}`,
};
