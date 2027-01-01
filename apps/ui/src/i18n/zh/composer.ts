export const composer = {
  commandPermissions: '命令以当前用户权限运行，无系统沙箱。',
  model: {
    title: '切换模型',
    scope: '仅当前会话',
    provider: '服务商',
    id: '模型 ID',
    enter: '输入模型 ID',
    current: '当前',
    manage: '管理密钥',
    reset: '跟随默认',
    apply: '切换',
    locked: '本轮结束后可切换',
    missing: '请先为此服务商配置密钥',
    loadError: '无法加载模型列表',
    failure: '模型切换失败',
    select: '选择模型',
    cancel: '取消',
    loading: '正在加载…',
    unknown: '密钥状态未知',
    saving: '切换中…',
  },
  /** Default reason written back to the context when the user skips a step without typing one. */
  skipDefaultReason: '先跳过这一步',

  // Textarea placeholder
  placeholderRunning: '输入插话…',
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
  editArgsLabel: '修改参数（确认后重新核验路径与规则）：',
  skipReasonLabel: '跳过原因',
  skipReasonPlaceholder: '说明原因（将写回上下文让模型调整方案）',

  // Input and footer
  chatOnly: '纯对话 · 未启用本地工具',
  openWorkspace: '绑定目录并新建会话',
  inputLabel: '向星舟发送指令或在运行中插话',
  imeGuard: 'IME 组字中 · Enter 保护',
  remember: '让 AI 记住',
  rememberTitle: '添加仅当前会话生效的要求（跨会话请用规则）',
  stopTitle: '优雅急停 (Esc Esc)',
  stop: '停止',
  steer: '插话',
  send: '发送',
};
