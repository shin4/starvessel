import { describe, expect, it } from 'vitest';
import { evaluateImeEnter } from '../hooks/useImeTextarea';

describe('CJK IME-safe Enter evaluation (M0-1 gate)', () => {
  const base = {
    key: 'Enter',
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 13,
    timeStamp: 1000,
    composingState: false,
    lastCompositionEndTs: null as number | null,
  };

  it('blocks Enter while event.isComposing is true', () => {
    const res = evaluateImeEnter({ ...base, isComposing: true });
    expect(res.action).toBe('block_ime');
  });

  it('blocks Enter when keyCode === 229 (Safari VK_PROCESSKEY)', () => {
    const res = evaluateImeEnter({ ...base, keyCode: 229 });
    expect(res.action).toBe('block_ime');
  });

  it('blocks Enter within 50ms of compositionend using event.timeStamp', () => {
    const res = evaluateImeEnter({
      ...base,
      timeStamp: 1032,
      lastCompositionEndTs: 1000,
    });
    expect(res.action).toBe('block_ime');
  });

  it('handles Safari inverted event timestamps via Math.abs (<50ms)', () => {
    const res = evaluateImeEnter({
      ...base,
      timeStamp: 996,
      lastCompositionEndTs: 1000,
    });
    expect(res.action).toBe('block_ime');
  });

  it('submits cleanly once >= 50ms have elapsed after compositionend', () => {
    const res = evaluateImeEnter({
      ...base,
      timeStamp: 1055,
      lastCompositionEndTs: 1000,
    });
    expect(res.action).toBe('submit');
  });

  it('ignores Shift+Enter so newline insertion stays native', () => {
    const res = evaluateImeEnter({ ...base, shiftKey: true });
    expect(res.action).toBe('ignore');
  });

  it('routes Cmd+Enter to follow_up when not composing', () => {
    const res = evaluateImeEnter({ ...base, metaKey: true });
    expect(res.action).toBe('follow_up');
  });
});
