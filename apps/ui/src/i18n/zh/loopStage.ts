export const loopStage = {
  who: { model: '模型', you: '你', vessel: '星舟', rule: '规则' },
  marks: { ink: '已完成', run: '进行中', todo: '未开始', wait: '待确认' },
  states: { run: '正在执行', todo: '等待中' },

  // Turn
  turn: (n: number) => `第 ${n} 轮`,
  prevTurn: '上一轮',
  nextTurn: '下一轮',
  backToCurrent: '回到当前轮',
  requestCount: (n: number) => `模型请求 ${n} 次`,
  ended: '已结束',
  stopped: '已停止',
  noNext: '没有记录到后续答复。',
  switchedModel: '换用模型',

  // Requests
  request: (n: number) => `请求 ${n}`,
  rulerAria: (max: string, whole: boolean) => `标尺，单位 token，0 到 ${max}${whole ? '，整个窗口' : ''}`,
  compactAt: (percent: number) => `到 ${percent}% 自动精简`,
  estimated: '估算',
  estimate: '上下文为本地估算，缓存复用量由服务商返回。',
  reused: '复用',
  fresh: '新算约',
  noCache: '未报告缓存',
  awaitUsage: '等待用量',
  noContext: '没有这次请求的上下文记录',

  // The model
  progress: { waiting: '正在等待模型答复', thinking: '正在思考', replying: '正在答复' },
  asks: {
    read: '要求读取文件', write: '要求写入文件', edit: '要求编辑文件',
    grep: '要求搜索内容', find: '要求查找文件', exec: '要求运行命令',
  },
  asksOther: (tool: string) => `要求调用 ${tool}`,
  asksMany: (n: number) => `要求调用 ${n} 个工具`,
  noText: '没有返回文字',
  output: '输出',
  tokenCount: (n: number) => `${n} tokens`,
  thinking: '思考',

  // You
  approve: {
    read: '是否读取', write: '是否写入', edit: '是否编辑',
    grep: '是否搜索', find: '是否查找', exec: '是否运行',
  },
  approveOther: (tool: string) => `是否调用 ${tool}`,
  approveContinue: '是否继续',
  approveWhere: '在输入框上方确认',
  editedArgs: '改了参数',
  originalArgs: '原提议',
  skip: '跳过',
  steered: (text: string) => `插话：${text}`,
  followedUp: (text: string) => `续做：${text}`,

  // StarVessel
  verbs: { read: '读取', write: '写入', edit: '编辑', grep: '搜索', find: '查找', exec: '运行' },
  use: (tool: string) => `调用 ${tool}`,
  toolFallback: '工具',
  lookups: (n: number) => `查阅与搜索 ${n} 次`,
  files: (verb: string, n: number) => `${verb} ${n} 个文件`,
  toolCalls: (n: number) => `调用 ${n} 次工具`,
  changed: '修改',
  told: (text: string) => `告诉模型：${text}`,
  compaction: '把此前的对话精简为摘要',
  preparing: '正在准备上下文',

  // Rules
  check: '检查',
  finalCheck: '交付前检查',
  checking: '正在运行检查',
  attached: (rule: string) => `附带提醒：${rule}`,
  reminded: (rule: string) => `提醒：${rule}`,
  moment: '时机',
  exitCode: (code: number) => `退出码 ${code}`,
  hintNote: '提醒已发给模型，是否遵守需看实际结果。',

  // Results
  sentTo: (n: number) => `已带入请求 ${n}`,
  unconfirmed: '未记录结果',
  legacyArgs: '这次调用未留下实际执行参数，只能查看模型提议。',
  noOutput: '无输出',
  truncated: '输出已截断',
  diffTruncated: '差异预览已截断',
  viewInChat: '在对话中定位',
  inspect: '在舷窗中查看',

  // What one request held
  requestContext: (n: number) => `请求 ${n} 的上下文`,
  contextWindowAria: '上下文窗口',
  tapeAria: (used: number, cached: number) => `窗口占用 ${used}%，复用约 ${cached}% 的输入`,
  usedPct: (used: number) => `窗口已用 ${used}%`,
  windowUsed: '窗口已用',
  cachePending: '复用量由服务商随答复返回',
  cacheUnreported: '服务商未报告缓存',
  feedback: '执行反馈',
  skipped: '已跳过',
  summarized: '此前的对话已精简为摘要',
  revealFile: (path: string) => `在文件管理器定位 ${path}`,
  midSessionTailNote: '中途新增的「让 AI 记住」追加在末尾，保留已有前缀。',

  // Before the first message
  guide: {
    title: '还没有请求',
    intro: '发出第一条消息后，星舟和模型的每次往返都会画在这里。读法如下。',
    request: '一次请求',
    requestNote: '发给模型的全部内容',
    hatch: '斜纹是复用的缓存',
    solid: '实心是新算的部分',
    model: '直接答复，或者要求使用工具',
    you: '决定哪些操作可以执行',
    vessel: '在本机执行，拿到结果',
    rule: '在你设定的时机提醒、拦截或检查',
    next: '下一次请求',
    nextNote: '结果接在末尾，再发给模型。这样来回，直到模型不再要求使用工具。',
  },
};
