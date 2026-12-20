import '@testing-library/jest-dom/vitest';

// The suite asserts the Chinese source strings, so pin a Chinese system language
// (jsdom reports en-US). English-specific tests opt in via setLocalePreference('en').
Object.defineProperty(window.navigator, 'language', { value: 'zh-CN', configurable: true });
