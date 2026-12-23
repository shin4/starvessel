import { isTauriRuntime, type CoreClient } from './client';
import { createTauriClient } from './tauri-bridge';

export async function createAppCoreClient(): Promise<CoreClient> {
  if (import.meta.env.DEV && !isTauriRuntime()) {
    const { createFixtureClient } = await import('./fixture-client');
    return createFixtureClient({ emptyInitial: new URLSearchParams(window.location.search).get('empty') === '1' });
  }
  return createTauriClient();
}
