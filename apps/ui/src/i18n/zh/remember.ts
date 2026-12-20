/** The 「让 AI 记住」 explanation card (RememberPrinciplePopover). */
export const remember = {
  title: '让 AI 记住 · 原理与实现',
  scopeLabel: '作用',
  scope: '仅对当前会话生效，聊长或触发历史精简后 AI 也不会忘。',
  whereLabel: '插入位置',
  whereBefore: '开局设好固定在系统前缀；聊到一半增删改时，按修改时间点',
  whereStrong: '锚定追加在消息流尾部',
  whereAfter: '，绝不回头篡改历史。',
  cacheLabel: '缓存保护',
  cache: '依靠「冻结前缀 + 尾部锚定追加」，前置系统提示与已发历史对话字节零改动，持续保住 KV Cache 命中率（更快更省）。',
  legendPrefix: '冻结前缀',
  legendHistory: '历史复用缓存',
  legendTail: '尾部追加',
};
