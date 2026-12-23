export const markdown = {
  remoteAutoLoadBlocked: (host: string, alt: string) =>
    `已拦截远程图片自动加载 · ${host}${alt ? `（${alt}）` : ''}`,
  openRemote: '在浏览器中打开',

  revealFile: (path: string) => `在文件管理器定位 ${path}`,
  revealFailed: (path: string) => `无法定位文件：${path}`,

  // Links and blocked schemes
  unsafeImageScheme: (src: string) => `[已拦截不安全图片协议: ${src}]`,
  openExternalFailed: '外部链接打开失败',
  blockedLink: (label: string) => `[已拦截链接: ${label}]`,
  revealedLocalFile: (href: string) => `已定位本地文件：${href}`,
};
