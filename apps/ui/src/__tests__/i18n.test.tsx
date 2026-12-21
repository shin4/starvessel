import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TopBar } from '../components/TopBar';
import type { SessionSummary } from '../core/client';
import { getLocale, getLocalePreference, getT, setLocalePreference } from '../i18n';
import { en } from '../i18n/en';
import { zh } from '../i18n/zh';

const CJK = /[\u3400-\u9fff]/;

function setSystemLanguage(lang: string) {
  Object.defineProperty(window.navigator, 'language', { value: lang, configurable: true });
}

/** Flattens a dictionary into `path → rendered string`, calling formatter entries with sample arguments. */
function flatten(node: unknown, path: string, out: Map<string, string>) {
  if (typeof node === 'string') {
    out.set(path, node);
  } else if (typeof node === 'function') {
    out.set(path, String((node as (...args: unknown[]) => unknown)(1, 2, 3, 4)));
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) flatten(value, path ? `${path}.${key}` : key, out);
  }
}

const SESSION: SessionSummary = {
  id: 'sess_test',
  title: 'Refactor auth refresh',
  workspace: null,
  model: 'deepseek-v4.1-flash',
  trustMode: 'ask',
  updatedAt: 1766041320,
  jsonlPath: '~/.starvessel/sessions/test.jsonl',
};

afterEach(() => {
  act(() => setLocalePreference('system'));
  setSystemLanguage('zh-CN');
});

describe('i18n', () => {
  it('follows the system language: Chinese systems get Chinese, everything else English', () => {
    expect(getLocalePreference()).toBe('system');
    for (const lang of ['zh-CN', 'zh-TW', 'zh']) {
      setSystemLanguage(lang);
      expect(getLocale()).toBe('zh');
    }
    for (const lang of ['en-US', 'ja-JP', 'de', '']) {
      setSystemLanguage(lang);
      expect(getLocale()).toBe('en');
    }
  });

  it('persists a pinned language and clears it when reverting to system', () => {
    act(() => setLocalePreference('en'));
    expect(getLocale()).toBe('en');
    expect(window.localStorage.getItem('sv-locale')).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe(en.common.documentTitle);

    act(() => setLocalePreference('system'));
    expect(window.localStorage.getItem('sv-locale')).toBeNull();
    expect(getLocale()).toBe('zh');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(getT()).toBe(zh);
  });

  it('re-renders mounted components when the language switches', () => {
    render(
      <TopBar
        session={SESSION}
        context={{ totalTokens: 0, limitTokens: 128000, cachedTokens: 0, cacheHitRatio: 0, buckets: [], turnDeltas: [] }}
        portholeOpen={false}
        hasPendingConfirm={false}
        onTogglePorthole={() => {}}
        onOpenCommandPalette={() => {}}
        onRevealWorkspace={() => {}}
        onPickWorkspace={() => {}}
      />,
    );
    expect(screen.getByText(zh.topBar.bind)).toBeInTheDocument();
    expect(screen.getByText(zh.topBar.porthole)).toBeInTheDocument();

    act(() => setLocalePreference('en'));
    expect(screen.getByText(en.topBar.bind)).toBeInTheDocument();
    expect(screen.getByText(en.topBar.porthole)).toBeInTheDocument();
    expect(screen.queryByText(zh.topBar.bind)).not.toBeInTheDocument();
  });

  it('keeps the English dictionary complete: same entries as Chinese and no Chinese left in it', () => {
    const zhFlat = new Map<string, string>();
    const enFlat = new Map<string, string>();
    flatten(zh, '', zhFlat);
    flatten(en, '', enFlat);

    expect([...enFlat.keys()]).toEqual([...zhFlat.keys()]);
    const leftovers = [...enFlat].filter(([, text]) => CJK.test(text)).map(([path]) => path);
    expect(leftovers).toEqual([]);
    const empty = [...enFlat].filter(([, text]) => text.trim() === '').map(([path]) => path);
    expect(empty).toEqual([...zhFlat].filter(([, text]) => text.trim() === '').map(([path]) => path));
  });
});
