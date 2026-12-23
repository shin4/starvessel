import type { Messages } from '../types';

export const m0Spike: NonNullable<Messages['m0Spike']> = {
  title: 'M0-1 dual-OS technical gate bench',
  startStress: 'Start 200 tok/s stress test',
  cspSample: `Remote image blocking: ![Remote architecture diagram](https://cdn.example.invalid/starvessel-csp-probe.png)

Raw HTML blocking: <script>alert("xss")</script><img src=x onerror="alert(1)" />

Valid workspace path: ![Local file](docs/jwt-flow.svg)

Out-of-scope path blocking: ![Out-of-scope probe](../../.ssh/id_rsa)`,
};
