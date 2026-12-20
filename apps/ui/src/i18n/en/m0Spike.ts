import type { Messages } from '../types';

export const m0Spike: Messages['m0Spike'] = {
  aria: 'M0-1 technical gate bench',
  title: 'M0-1 dual-OS technical gate bench',
  clientLine: (mode: string) => `CoreClient (${mode}) · zero @tauri-apps leaks`,
  close: 'Close the M0-1 bench',

  // Card 1: streaming frame rate
  fpsTitle: '200 tok/s streaming Markdown frame rate',
  fpsPaused: 'Paused in background',
  fpsNoteBefore: '30ms throttled batching + memo isolation of settled blocks + ',
  fpsNoteAfter: ', target ≥ 60fps.',
  stopStress: 'Stop stress test',
  startStress: 'Start 200 tok/s stress test',

  // Card 2: IME
  imeTitle: 'CJK IME 50ms debounce & 40px fallback bar',
  endSimulation: 'End simulated composition',
  startSimulation: 'Simulate IME composition',
  triggerConfigConfirm: 'Trigger a config-write confirmation',
  imeEmpty: 'Type with an IME in the input below, or click the simulate button, to watch events…',

  // Card 3: CSP and keychain
  cspTitle: 'WebView CSP remote image blocking · zero raw HTML · sv-asset:// scope isolation',
  getExposed: 'exposed (violation)!',
  getRemoved: 'removed',
  keyNotConfigured: 'not set',
  testWrite: 'Test write',
  demoKeySaved:
    'Saved to the system keychain bound to host api.deepseek.com; the plaintext never returns to the WebView',
  cspSample: `Remote image blocking: ![Remote architecture diagram](https://cdn.example.invalid/starvessel-csp-probe.png)

Raw HTML blocking: <script>alert("xss")</script><img src=x onerror="alert(1)" />

Valid workspace path: ![Local preview](docs/jwt-flow.svg)

Out-of-scope path blocking: ![Out-of-scope probe](../../.ssh/id_rsa)`,
};
