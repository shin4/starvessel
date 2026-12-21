export const markdown = {
  remoteAutoLoadBlocked: (host: string, alt: string) =>
    `已拦截远程图片自动加载 · ${host}${alt ? `（${alt}）` : ''}`,
  openRemote: '在浏览器中打开',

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
