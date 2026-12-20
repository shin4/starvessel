import { useSyncExternalStore } from 'react';
import { en } from './en';
import { zh } from './zh';
import type { Messages } from './types';

export type { Messages };
export type Locale = 'zh' | 'en';
export type LocalePreference = 'system' | Locale;

const STORAGE_KEY = 'sv-locale';
const DICTS: Record<Locale, Messages> = { zh, en };
const listeners = new Set<() => void>();

function readStoredPreference(): LocalePreference {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    if (value === 'zh' || value === 'en') return value;
  } catch {
    // Storage unavailable
  }
  return 'system';
}

let preference: LocalePreference = typeof window === 'undefined' ? 'system' : readStoredPreference();

/** Chinese systems get Chinese; every other system language falls back to English. */
function systemLocale(): Locale {
  const lang = typeof navigator === 'undefined' ? '' : navigator.language;
  return /^zh\b/i.test(lang) ? 'zh' : 'en';
}

export function getLocalePreference(): LocalePreference {
  return preference;
}

export function getLocale(): Locale {
  return preference === 'system' ? systemLocale() : preference;
}

/** Current dictionary for code outside React; components use `useT()` so they re-render on a switch. */
export function getT(): Messages {
  return DICTS[getLocale()];
}

function applyLocaleToDocument() {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = getLocale() === 'zh' ? 'zh-CN' : 'en';
  document.title = getT().common.documentTitle;
}

function notify() {
  applyLocaleToDocument();
  listeners.forEach((listener) => listener());
}

export function setLocalePreference(next: LocalePreference) {
  preference = next;
  try {
    if (next === 'system') {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, next);
    }
  } catch {
    // Locale still applied even if storage is blocked
  }
  notify();
}

function onStorage(e: StorageEvent) {
  if (e.key !== STORAGE_KEY) return;
  preference = e.newValue === 'zh' || e.newValue === 'en' ? e.newValue : 'system';
  notify();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0 && typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    window.addEventListener('languagechange', notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('languagechange', notify);
    }
  };
}

/** Three-state language setting (system / 中文 / English), persisted like the theme. */
export function useLocale() {
  const locale = useSyncExternalStore(subscribe, getLocale, getLocale);
  const pref = useSyncExternalStore(subscribe, getLocalePreference, getLocalePreference);
  return { locale, preference: pref, setPreference: setLocalePreference };
}

/** The dictionary for the active locale; subscribes the component to language switches. */
export function useT(): Messages {
  return DICTS[useSyncExternalStore(subscribe, getLocale, getLocale)];
}

applyLocaleToDocument();
