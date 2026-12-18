import { isTauriRuntime, type CoreClient } from './client';
import { createFixtureClient, type FixtureCoreClient } from './fixture-client';
import { createTauriClient } from './tauri-bridge';

export function createAppCoreClient(): CoreClient {
  if (isTauriRuntime()) {
    return createTauriClient();
  }
  const emptyInitial =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('empty') === '1';
  return createFixtureClient({ emptyInitial });
}

export function asFixtureClient(client: CoreClient): FixtureCoreClient | null {
  return client.mode === 'fixture' ? (client as FixtureCoreClient) : null;
}
