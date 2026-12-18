import { describe, expect, it } from 'vitest';
import { isValidAllowedHost } from '../components/SettingsDialog';

describe('SettingsDialog allowedHost validation (#1 host binding)', () => {
  it('accepts bare hostnames and host:port endpoints (including LAN/local Magpie)', () => {
    expect(isValidAllowedHost('api.deepseek.com')).toBe(true);
    expect(isValidAllowedHost('api.anthropic.com')).toBe(true);
    expect(isValidAllowedHost('127.0.0.1:3425')).toBe(true);
    expect(isValidAllowedHost('192.168.6.198:3425')).toBe(true);
    expect(isValidAllowedHost('localhost:8080')).toBe(true);
  });

  it('rejects schemes, paths, queries, userinfo, and whitespace', () => {
    expect(isValidAllowedHost('https://api.deepseek.com')).toBe(false);
    expect(isValidAllowedHost('http://127.0.0.1:3425')).toBe(false);
    expect(isValidAllowedHost('api.deepseek.com/v1')).toBe(false);
    expect(isValidAllowedHost('api.deepseek.com?a=1')).toBe(false);
    expect(isValidAllowedHost('user:pass@api.deepseek.com')).toBe(false);
    expect(isValidAllowedHost('')).toBe(false);
    expect(isValidAllowedHost('   ')).toBe(false);
  });
});
