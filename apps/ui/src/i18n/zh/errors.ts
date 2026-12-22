export const errors = {
  fallback: '操作未能完成',
  hostMismatch: '模型服务主机或端口已变化，请重新授权后再发送',
  keychain: '尚未配置当前模型的 BYOK API Key，或系统钥匙串暂不可访问',
  offline: '本地星舟服务已断开，请点「重试连接」。仍连不上时，再重新打开应用',
  busy: '当前会话仍在执行中，可按 Enter 即时插话或按 Esc Esc 急停',
  unsafeExternalUrl: (protocol: string) => `仅允许打开 http/https 外部链接，已拦截协议: ${protocol}`,
};
