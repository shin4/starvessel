export const gauge = {
  aria: '明窗刻度',
  openLens: '展开明窗 (⌘.)',
  lens: '明窗',
  rulerAria: (used: string, limit: string, cachePct: number) =>
    `上下文窗口刻度：已用 ${used}，上限 ${limit}${cachePct > 0 ? `，其中 ${cachePct}% 复用缓存` : ''}`,
  reused: '复用',
  fresh: '新算',
  loop: '循环',
  loopOfTurn: (turn: string) => `${turn} 循环`,
  waiting: '待确认',
  running: '运行中',
  ready: '就绪',
};
