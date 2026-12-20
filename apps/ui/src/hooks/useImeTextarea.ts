import { useCallback, useRef, useState } from 'react';
import type { CompositionEvent, KeyboardEvent } from 'react';
import { getT } from '../i18n';

export interface ImeTelemetryEvent {
  id: number;
  kind: 'compositionstart' | 'compositionupdate' | 'compositionend' | 'enter_blocked' | 'enter_submit' | 'followup_submit';
  detail: string;
  timeStamp: number;
}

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
  | { action: 'follow_up' };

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

  // ⌘Enter / Ctrl+Enter / Alt+Enter queues a follow-up (does not conflict with IME confirmation)
  if ((input.metaKey || input.ctrlKey || input.altKey) && !input.shiftKey) {
    if (input.composingState || input.isComposing || input.keyCode === 229) {
      return { action: 'block_ime', reason: 'composing-modifier' };
    }
    return { action: 'follow_up' };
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

  return { action: 'submit' };
}

export interface UseImeTextareaOptions {
  onSubmit: () => void;
  onFollowUp?: () => void;
}

export function useImeTextarea({ onSubmit, onFollowUp }: UseImeTextareaOptions) {
  const [isComposing, setIsComposing] = useState(false);
  const [compositionBuffer, setCompositionBuffer] = useState('');
  const [telemetry, setTelemetry] = useState<ImeTelemetryEvent[]>([]);

  const composingRef = useRef(false);
  const lastCompEndTsRef = useRef<number | null>(null);
  const seqRef = useRef(0);

  const pushTelemetry = useCallback((kind: ImeTelemetryEvent['kind'], detail: string, timeStamp: number) => {
    seqRef.current += 1;
    const item: ImeTelemetryEvent = {
      id: seqRef.current,
      kind,
      detail,
      timeStamp: Math.round(timeStamp * 10) / 10,
    };
    setTelemetry((prev) => [item, ...prev].slice(0, 12));
  }, []);

  const handleCompositionStart = useCallback(
    (e: CompositionEvent<HTMLTextAreaElement>) => {
      composingRef.current = true;
      setIsComposing(true);
      setCompositionBuffer(e.data || '');
      pushTelemetry('compositionstart', getT().ime.compositionStart(e.data || ''), e.timeStamp);
    },
    [pushTelemetry],
  );

  const handleCompositionUpdate = useCallback(
    (e: CompositionEvent<HTMLTextAreaElement>) => {
      setCompositionBuffer(e.data || '');
      pushTelemetry('compositionupdate', getT().ime.candidate(e.data || ''), e.timeStamp);
    },
    [pushTelemetry],
  );

  const handleCompositionEnd = useCallback(
    (e: CompositionEvent<HTMLTextAreaElement>) => {
      composingRef.current = false;
      // IMPORTANT: Use event.timeStamp (not Date.now() / performance.now())
      lastCompEndTsRef.current = e.timeStamp;
      setIsComposing(false);
      setCompositionBuffer('');
      pushTelemetry('compositionend', getT().ime.committed(e.data || ''), e.timeStamp);
    },
    [pushTelemetry],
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

      if (decision.action === 'block_ime') {
        // Per modern-web-guidance/ime-safe-enter-submit: prevent stray newline in textarea
        // while keeping IME confirmation intact and blocking premature submit.
        e.preventDefault();
        pushTelemetry('enter_blocked', getT().ime.enterBlocked(decision.reason), e.timeStamp);
        return;
      }

      e.preventDefault();
      if (decision.action === 'follow_up') {
        pushTelemetry('followup_submit', getT().ime.followUp, e.timeStamp);
        onFollowUp?.();
      } else {
        pushTelemetry('enter_submit', getT().ime.submit, e.timeStamp);
        onSubmit();
      }
    },
    [onFollowUp, onSubmit, pushTelemetry],
  );

  /** Test helper for M0-1 spike panel to toggle simulated composition state cleanly without stealing focus. */
  const setSimulatedComposing = useCallback(
    (active: boolean, sample = 'zhongwen') => {
      const ts = typeof performance !== 'undefined' ? performance.now() : 0;
      composingRef.current = active;
      setIsComposing(active);
      setCompositionBuffer(active ? sample : '');
      if (active) {
        pushTelemetry('compositionstart', getT().ime.simulatedStart(sample), ts);
      } else {
        lastCompEndTsRef.current = ts;
        pushTelemetry('compositionend', getT().ime.simulatedEnd, ts);
      }
    },
    [pushTelemetry],
  );

  return {
    isComposing,
    compositionBuffer,
    telemetry,
    handleCompositionStart,
    handleCompositionUpdate,
    handleCompositionEnd,
    handleKeyDown,
    setSimulatedComposing,
  };
}
