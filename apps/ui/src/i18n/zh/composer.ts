export const composer = {
  /** Default reason written back to the context when the user skips a step without typing one. */
  skipDefaultReason: '先跳过这一步',

  // Textarea placeholder
  placeholderRunning: '输入插话，⌘Enter 排队…',
  placeholderContinue: '继续对话…',
  placeholderNew: '输入消息…',

  // Error strip
  error: '出错',
  reauthorizeHost: '重新授权 Host',
  goSetKey: '前往配置密钥',
  retryConnection: '重试连接',
  dismissError: '关闭错误提示',

  // 40px IME confirmation bar
  composingWaiting: '组字中 · 待确认',
  confirmAfterCommit: '上屏后确认',

  // Full confirmation
  confirmAria: '操作确认',
  configGuard: '配置保护',
  waiting: '待确认',
  cancelEdit: '取消修改',
  recheckAndRun: '重验并执行',
  cancelSkipAria: '取消跳过',
  cancel: '取消',
  confirmSkip: '确认跳过',
  skip: '跳过',
  editArgs: '改参数',
  alwaysAllowHere: '本目录始终放行',
  run: '执行',
  editArgsLabel: '修改参数（确认后重新经 PathFacts 与规则二次核验）：',
  skipReasonLabel: '跳过原因',
  skipReasonPlaceholder: '说明原因（将写回上下文让模型调整方案）',

  // Input and footer
  inputLabel: '向星舟发送指令、运行中插话或排队续做',
  imeGuard: 'IME 组字中 · Enter 保护',
  bindFolder: '绑定目录',
  remember: '让 AI 记住',
  helpAria: '快捷键与输入说明',
  helpLine: (isRunning: boolean) => `Enter ${isRunning ? '插话' : '发送'} · ⌘Enter 排队 · Esc Esc 急停`,
  helpSend: '发送 / 运行中插话',
  helpQueue: '排队续做',
  helpNewline: '换行',
  helpStop: '急停',
  stopTitle: '优雅急停 (Esc Esc)',
  stop: '停止',
  queueTitle: '等待本轮结束后自动续做 (⌘Enter)',
  queue: '排队',
  steer: '插话',
  send: '发送',
};
