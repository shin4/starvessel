/** M0-1 technical gate bench (developer verification panel). */
export const m0Spike = {
  title: 'M0-1 双端技术门禁验证台',
  startStress: '启动 200 tok/s 压测',
  cspSample: `远端图片拦截测试：![远程架构图](https://cdn.example.invalid/starvessel-csp-probe.png)

原始 HTML 拦截测试：<script>alert("xss")</script><img src=x onerror="alert(1)" />

工作区合法路径：![本地文件](docs/jwt-flow.svg)

越界路径拦截：![越界探测](../../.ssh/id_rsa)`,
};
