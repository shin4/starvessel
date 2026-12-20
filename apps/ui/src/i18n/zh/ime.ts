/** Event log lines of the M0-1 IME spike panel. */
export const ime = {
  compositionStart: (data: string) => `开始组字 "${data}"`,
  candidate: (data: string) => `候选 "${data}"`,
  committed: (data: string) => `上屏 "${data}"`,
  enterBlocked: (reason: string) => `拦截 Enter (${reason})`,
  followUp: '⌘Enter 排队续做',
  submit: 'Enter 安全提交',
  simulatedStart: (sample: string) => `[模拟组字] "${sample}"`,
  simulatedEnd: '[模拟组字结束]',
};
