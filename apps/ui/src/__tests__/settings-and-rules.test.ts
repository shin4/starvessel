import { describe, expect, it } from 'vitest';
import { inspectEndpoint } from '../core/provider-endpoint';

describe('Provider Base URL and key binding', () => {
  it('derives the host, preserves the path and distinguishes LAN HTTP from loopback', () => {
    expect(inspectEndpoint(' https://API.Example.org:8443/gateway/v1 ')).toEqual({
      baseUrl: 'https://API.Example.org:8443/gateway/v1', host: 'api.example.org:8443', binding: 'api.example.org:8443', mode: 'https',
    });
    expect(inspectEndpoint('https://example.org')?.binding).toBe('example.org:443');
    expect(inspectEndpoint('http://localhost')?.binding).toBe('localhost:80');
    for (const host of ['localhost', '127.0.0.1:8000', '[::1]']) {
      expect(inspectEndpoint(`http://${host}/v1`)?.mode).toBe('local');
    }
    expect(inspectEndpoint('http://[fc00::]:3425/v1')?.mode).toBe('lan');
    expect(inspectEndpoint('https://[fc00::]:3425/v1')?.mode).toBe('https');
    for (const host of ['192.0.2.10', 'api.example.org', 'localhost.example', '[fc::]']) {
      expect(inspectEndpoint(`http://${host}`)?.mode).toBe('blocked');
    }
  });

  it('rejects credentials, ambiguous hosts, invalid ports and non-HTTP URLs', () => {
    for (const value of ['', ' ', 'api.example.org', 'file:///path', 'https:example.org',
      'https://api.example.org?a=1', 'https://example.org/#x', 'https://user:pass@example.org',
      'https://foo bar', 'https://api.example.org:', 'https://api.example.org:0', 'http://127.1',
      'https://api.example.org:70000', 'https://%65xample.org', 'https://bad_name.example']) {
      expect(inspectEndpoint(value)).toBeNull();
    }
  });
});
