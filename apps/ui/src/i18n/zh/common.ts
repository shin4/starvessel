export const common = {
  productName: '星舟',
  documentTitle: '星舟 StarVessel — 明窗书桌',
  taskStatus: '任务运行状态',
  /** The four loop beats, in order. */
  beats: ['上下文', '思考', '工具', '答复'],
  /** The four context buckets, keyed by `ContextBucketKey`. */
  buckets: {
    system: '系统',
    rules_and_notes: '规则与记住',
    files_and_tools: '文件与工具',
    conversation: '对话',
  },
  justNow: '刚刚',
  minutesAgo: (n: number) => `${n} 分钟前`,
};
