import { describe, expect, it } from 'vitest';
import { assertSafeExternalUrl } from '../core/client';
import { createFixtureClient } from '../core/fixture-client';

describe('CoreClient & FixtureClient invariants', () => {
  it('never exposes keychain.get() on CoreClient host', async () => {
    const client = createFixtureClient();
    expect('get' in client.host.keychain).toBe(false);
    expect('listPeers' in client).toBe(false);
    expect('delegatePeer' in client).toBe(false);
    expect('followUp' in client).toBe(false);

    const status = await client.host.keychain.status('deepseek');
    expect(status.configured).toBe(true);
    expect(status.hint).toBe('sk-···9f2a');
    const { providers } = await client.listModelOptions();
    expect(providers.find((p) => p.id === 'deepseek')?.host).toBe('api.deepseek.com');
  });

  it('restricts openExternal strictly to http: and https: protocols', () => {
    expect(assertSafeExternalUrl('https://starvessel.local/docs')).toBe('https://starvessel.local/docs');
    expect(() => assertSafeExternalUrl('file:///etc/passwd')).toThrow();
    expect(() => assertSafeExternalUrl('javascript:alert(1)')).toThrow();
  });

  it('honestly separates StarVessel undo files from external exec changes', async () => {
    const client = createFixtureClient();
    const report = await client.undoTurn('sess_7f3a9c', 'e_a305f819');
    expect(report.restoredFiles).toEqual(['src/auth.rs']);
    expect(report.skippedExternal.length).toBeGreaterThan(0);
  });

  it('supports pure-chat sessions with workspace: null', async () => {
    const client = createFixtureClient();
    const created = await client.createSession(null);
    expect(created.workspace).toBeNull();
    expect(created.trustMode).toBe('ask');
  });
});
