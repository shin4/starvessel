import { useCallback, useRef, useState } from 'react';
import type { CompositionEvent, KeyboardEvent } from 'react';
export interface ImeEnterCheckInput {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode: number;
  timeStamp: number;
  composingState: boolean;
  lastCompositionEndTs: number | null;
  debounceMs?: number;
}

export type ImeEnterDecision =
  | { action: 'ignore' }
  | { action: 'block_ime'; reason: string }
  | { action: 'submit' }
  | { action: 'block_modifier' };

/**
 * Pure, deterministic CJK IME Enter decision helper.
 * Implements modern-web-guidance/ime-safe-enter-submit + StarVessel v2 M0-1 rules:
 * 1. `isComposing` OR internal composition state
 * 2. `keyCode === 229` (VK_PROCESSKEY — handles Safari WebKit bug 165004)
 * 3. `Math.abs(event.timeStamp - lastCompositionEndTs) < 50` (event.timeStamp, never Date.now())
 */
export function evaluateImeEnter(input: ImeEnterCheckInput): ImeEnterDecision {
  const debounceMs = input.debounceMs ?? 50;

  if (input.key !== 'Enter') {
    return { action: 'ignore' };
  }

  // Shift+Enter inserts a newline naturally
  if (input.shiftKey) {
    return { action: 'ignore' };
  }

  if (input.composingState || input.isComposing) {
    return { action: 'block_ime', reason: 'isComposing' };
  }

  if (input.keyCode === 229) {
    return { action: 'block_ime', reason: 'keyCode===229' };
  }

  if (
    input.lastCompositionEndTs !== null &&
    Math.abs(input.timeStamp - input.lastCompositionEndTs) < debounceMs
  ) {
    const delta = Math.abs(input.timeStamp - input.lastCompositionEndTs).toFixed(1);
    return { action: 'block_ime', reason: `50ms-debounce (${delta}ms)` };
  }

  // Retired shortcuts must never silently send or steer with the draft.
  if (input.metaKey || input.ctrlKey || input.altKey) return { action: 'block_modifier' };
  return { action: 'submit' };
}

export interface UseImeTextareaOptions {
  onSubmit: () => void;
}

export function useImeTextarea({ onSubmit }: UseImeTextareaOptions) {
  const [isComposing, setIsComposing] = useState(false);
  const [compositionBuffer, setCompositionBuffer] = useState('');

  const composingRef = useRef(false);
  const lastCompEndTsRef = useRef<number | null>(null);
  const handleCompositionStart = useCallback(
    (e: CompositionEvent<HTMLTextAreaElement>) => {
      composingRef.current = true;
      setIsComposing(true);
      setCompositionBuffer(e.data || '');
    },
    [],
  );

  const handleCompositionUpdate = useCallback(
    (e: CompositionEvent<HTMLTextAreaElement>) => {
      setCompositionBuffer(e.data || '');
    },
    [],
  );

  const handleCompositionEnd = useCallback(
    (e: CompositionEvent<HTMLTextAreaElement>) => {
      composingRef.current = false;
      // IMPORTANT: Use event.timeStamp (not Date.now() / performance.now())
      lastCompEndTsRef.current = e.timeStamp;
      setIsComposing(false);
      setCompositionBuffer('');
    },
    [],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      const native = e.nativeEvent;
      const decision = evaluateImeEnter({
        key: e.key,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        isComposing: native.isComposing,
        keyCode: native.keyCode,
        timeStamp: e.timeStamp,
        composingState: composingRef.current,
        lastCompositionEndTs: lastCompEndTsRef.current,
      });

      if (decision.action === 'ignore') return;

      e.preventDefault();
      if (decision.action === 'submit') onSubmit();
    },
    [onSubmit],
  );

  return {
    isComposing,
    compositionBuffer,
    handleCompositionStart,
    handleCompositionUpdate,
    handleCompositionEnd,
    handleKeyDown,
  };
}
