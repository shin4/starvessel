export const turnStream = {
  // External agent usage
  usageExact: (input: string, output: string) => `输入 ${input} · 输出 ${output} tokens`,
  usageSubscription: (label: string) => `外部订阅计费（${label}）`,
  usageUnknown: '外部引擎未上报（不伪装为 $0）',
  usage: (text: string) => `用量：${text}`,

  // Step-row kinds (52px column)
  kindRule: '规则',
  kindHint: '提醒',
  kindProgress: '进度',
  kindRequest: '请求',
  kindLog: '记录',
  kindExternal: '外部',
  kindSteer: '插话',
  interruptedInput: '未发送',
  cancelledInput: '已取消',
  recoverInput: '放回输入框',
  kindQueued: '排队',
  kindThinking: '思考',
  toolFallback: '工具',

  // Collapsed routine process summary
  processTools: (n: number) => `${n} 步工具`,
  processRuleRun: (cmd: string) => `已运行 ${cmd}`,
  processRuleHints: (n: number) => `${n} 条规则提醒`,

  // External agent sub-track
  peerRunning: (elapsed: string) => `进行中 ${elapsed}`,
  peerWaiting: (elapsed: string) => `等待确认 ${elapsed}`,
  peerDone: '已完成',
  peerStopped: '已停止',
  peerTrackAria: (name: string) => `${name} 外部协同子轨`,
  externalAgent: '外部协作者',
  collapse: '收起',
  expand: '展开',
  stop: '停止',
  handle: '去处理 ↵',

  // File changes
  originExecAndPeer: 'exec 与外部协作者',
  originPeer: '外部协作者',
  reverted: '已撤回',
  undo: '撤回',
  externalNote: (origin: string) => `由 ${origin} 产生，不可撤回`,
  list: '列表',
  gitDiffHint: '请在终端执行 git diff 审阅外部命令改动',
  externalListItem: (path: string, fromPeer: boolean) => `${path}（${fromPeer ? '外部协作者' : 'exec'}）`,

  // 「让 AI 记住」 notes bar
  notesAria: '让 AI 记住（仅当前会话生效）',
  notesTitle: '让 AI 记住：',
  editNoteLabel: '编辑「让 AI 记住」条目',
  editNoteTitle: '点击编辑此条要求',
  removeNote: (item: string) => `移除要求 ${item}`,
  newNoteLabel: '新增「让 AI 记住」条目',
  notePlaceholder: '例如：输出保留原有类型签名（仅当前会话生效）',
  add: '添加',
  addNote: '加一条',

  // Undo report
  undoReportAria: '撤回结果明细',
  undoReportTitle: '已撤回（仅还原 .undo 备份）',
  restoredFiles: (count: number) => `已一键撤回（${count} 个文件）`,
  skippedExternal: (count: number) => `外部改动保持原样（${count} 项）`,
  none: '无',
  closeUndoReport: '关闭撤回报告',

  // Turns
  selectTurn: (turn: string) => `选择第 ${turn} 轮查看上下文`,
  forkTitle: '从此处分叉试新思路（对话分叉，磁盘文件保持原样）',
  fork: '分叉',
  saveAsRule: '存为规则',

  // Tool results
  interrupted: '已中断',
  uncertain: '结果不确定',
  failed: '未成功',
  blobRevealed: (target: string) => `已定位溢出输出文件：${target}`,
  blobRevealFailed: '无法定位溢出输出文件',
  fullOutput: '完整输出',

  // Thinking and streaming
  thoughtSummary: (chars: number) => `摘要 ${chars} 字`,
  generating: '生成中…',
  generatingPrefix: '正在生成 · ',
  backToLatest: '回到最新',
};
