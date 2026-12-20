/** M0-1 technical gate bench (developer verification panel). */
export const m0Spike = {
  aria: 'M0-1 技术门禁验证台',
  title: 'M0-1 双端技术门禁验证台',
  clientLine: (mode: string) => `CoreClient (${mode}) · 零 @tauri-apps 泄漏`,
  close: '收起 M0-1 验证台',

  // Card 1: streaming frame rate
  fpsTitle: '200 tok/s 流式 Markdown 帧率',
  fpsPaused: '后台暂停',
  fpsNoteBefore: '30ms 节流合并推送 + 已落定块 memo 隔离 + ',
  fpsNoteAfter: '，目标 ≥ 60fps。',
  stopStress: '停止压测',
  startStress: '启动 200 tok/s 压测',

  // Card 2: IME
  imeTitle: 'CJK IME 50ms 防抖 & 40px 降级条',
  endSimulation: '结束模拟组字',
  startSimulation: '模拟中文组字态',
  triggerConfigConfirm: '触发配置写保护确认',
  imeEmpty: '在下方输入框用拼音/五笔打字或点击模拟按钮观察事件…',

  // Card 3: CSP and keychain
  cspTitle: 'WebView CSP 远程图片拦截 · 零原始 HTML · sv-asset:// 域隔离',
  getExposed: '违规暴露!',
  getRemoved: '已移除',
  keyNotConfigured: '未配置',
  testWrite: '测试写入',
  demoKeySaved: '已绑定目标 Host (api.deepseek.com) 写入系统钥匙串，明文不回传 WebView',
  cspSample: `远端图片拦截测试：![远程架构图](https://cdn.example.invalid/starvessel-csp-probe.png)

原始 HTML 拦截测试：<script>alert("xss")</script><img src=x onerror="alert(1)" />

工作区合法路径：![本地预览](docs/jwt-flow.svg)

越界路径拦截：![越界探测](../../.ssh/id_rsa)`,
};
