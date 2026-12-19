import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'sv-color-scheme';

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function readStoredPreference(): ThemePreference {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    if (value === 'light' || value === 'dark') return value;
  } catch {
    // Storage unavailable
  }
  return 'system';
}

function applyThemeToDocument(pref: ThemePreference) {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (pref === 'light' || pref === 'dark') {
    meta?.setAttribute('content', pref);
    document.documentElement.dataset.theme = pref;
  } else {
    meta?.setAttribute('content', 'light dark');
    delete document.documentElement.dataset.theme;
  }
}

/**
 * Three-state color-scheme manager compliant with modern-web-guidance/dark-mode-toggle:
 * - Reflects override in `<meta name="color-scheme">` AND `data-theme` fallback
 * - Persists explicit overrides in `localStorage` and removes entry when reverting to `system`
 * - Listens to OS `prefers-color-scheme` changes without ever wiping pinned user choices
 * - Syncs across windows via `storage` event
 */
export function useTheme() {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readStoredPreference());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());

  const resolved: ResolvedTheme = preference === 'system' ? systemTheme : preference;

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    applyThemeToDocument(next);
    try {
      if (next === 'system') {
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, next);
      }
    } catch {
      // Theme still applied even if storage is blocked
    }
  }, []);

  /** Two-state quick flip: toggles opposite of rendered theme; removes pin if matching system. */
  const toggleTheme = useCallback(() => {
    const target: ResolvedTheme = resolved === 'dark' ? 'light' : 'dark';
    if (target === systemTheme) {
      setPreference('system');
    } else {
      setPreference(target);
    }
  }, [resolved, systemTheme, setPreference]);

  /** Three-state cycle that always flips visually on first click from `system` and visits all 3 states. */
  const cycleTheme = useCallback(() => {
    if (preference === 'system') {
      setPreference(systemTheme === 'dark' ? 'light' : 'dark');
    } else if (preference === 'dark') {
      setPreference(systemTheme === 'dark' ? 'system' : 'light');
    } else {
      setPreference(systemTheme === 'light' ? 'system' : 'dark');
    }
  }, [preference, systemTheme, setPreference]);

  useEffect(() => {
    applyThemeToDocument(preference);
  }, [preference]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => {
      setSystemTheme(e.matches ? 'dark' : 'light');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return;
      const next = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'system';
      setPreferenceState(next);
      applyThemeToDocument(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return {
    preference,
    resolved,
    systemTheme,
    setPreference,
    toggleTheme,
    cycleTheme,
  };
}
