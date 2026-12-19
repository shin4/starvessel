import { useCallback, useEffect, useRef, useState } from 'react';
import { Pin } from 'lucide-react';

export interface RememberTipControllerOptions {
  /** Whether clicking the trigger opens/pins the popover (toggletip mode) vs performing another action. */
  openOnClick?: boolean;
  hoverOpenDelayMs?: number;
  hoverCloseDelayMs?: number;
}

function safeIsPopoverOpen(el: HTMLElement | null): boolean {
  if (!el) return false;
  try {
    return el.matches(':popover-open');
  } catch {
    return false;
  }
}

function safeShowPopover(el: HTMLElement | null) {
  if (!el || typeof el.showPopover !== 'function') return;
  try {
    if (!safeIsPopoverOpen(el)) {
      el.showPopover();
    }
  } catch {
    // Ignore if already open or detached
  }
}

function safeHidePopover(el: HTMLElement | null) {
  if (!el || typeof el.hidePopover !== 'function') return;
  try {
    if (safeIsPopoverOpen(el)) {
      el.hidePopover();
    }
  } catch {
    // Ignore if already closed or detached
  }
}

/**
 * WCAG 1.4.13 compliant hover + focus + optional click controller for native `popover="hint"`:
 * - Hoverable: moving the pointer from the trigger across the anchor gap into the popover keeps it open.
 * - Dismissible: pressing Escape closes immediately without moving pointer hover or keyboard focus.
 * - Persistent: stays visible while hovered, focused, or explicitly clicked open.
 * - Uses a callback ref so conditionally mounted triggers (e.g., pinned notes bar) always wire `toggle`.
 */
export function useRememberTipController({
  openOnClick = false,
  hoverOpenDelayMs = 110,
  hoverCloseDelayMs = 220,
}: RememberTipControllerOptions = {}) {
  const [popoverEl, setPopoverEl] = useState<HTMLDivElement | null>(null);
  const popoverElRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinnedByClickRef = useRef(false);
  const [isOpen, setIsOpen] = useState(false);

  const popoverRef = useCallback((node: HTMLDivElement | null) => {
    popoverElRef.current = node;
    setPopoverEl(node);
  }, []);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const openNow = useCallback(() => {
    clearTimers();
    safeShowPopover(popoverElRef.current);
  }, [clearTimers]);

  const closeNow = useCallback(() => {
    clearTimers();
    pinnedByClickRef.current = false;
    safeHidePopover(popoverElRef.current);
  }, [clearTimers]);

  const scheduleOpen = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (safeIsPopoverOpen(popoverElRef.current)) return;
    if (openTimerRef.current) clearTimeout(openTimerRef.current);
    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null;
      safeShowPopover(popoverElRef.current);
    }, hoverOpenDelayMs);
  }, [hoverOpenDelayMs]);

  const scheduleClose = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (pinnedByClickRef.current) return;
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      safeHidePopover(popoverElRef.current);
    }, hoverCloseDelayMs);
  }, [hoverCloseDelayMs]);

  // Sync `isOpen` from the native popover `toggle` event (source of truth for Escape/light-dismiss)
  useEffect(() => {
    if (!popoverEl) {
      setIsOpen(false);
      pinnedByClickRef.current = false;
      return;
    }
    const onToggle = (ev: Event) => {
      const te = ev as ToggleEvent;
      const opened = te.newState === 'open';
      setIsOpen(opened);
      if (!opened) {
        pinnedByClickRef.current = false;
      }
    };
    popoverEl.addEventListener('toggle', onToggle);
    return () => {
      popoverEl.removeEventListener('toggle', onToggle);
      clearTimers();
    };
  }, [popoverEl, clearTimers]);

  // WCAG 1.4.13 Dismissible: Escape closes even when focus stays on trigger or pointer hovers tooltip
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeNow();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, closeNow]);

  const triggerProps = {
    onPointerEnter: scheduleOpen,
    onPointerLeave: scheduleClose,
    onFocus: openNow,
    onBlur: scheduleClose,
    ...(openOnClick
      ? {
          onClick: () => {
            pinnedByClickRef.current = true;
            openNow();
          },
        }
      : {}),
  };

  const popoverProps = {
    onPointerEnter: () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    },
    onPointerLeave: scheduleClose,
  };

  return {
    popoverRef,
    isOpen,
    openNow,
    closeNow,
    triggerProps,
    popoverProps,
  };
}

export interface RememberPrinciplePopoverProps {
  id: string;
  testId: string;
  popoverRef: React.Ref<HTMLDivElement>;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

/**
 * Quiet, restrained explanation card for「让 AI 记住」:
 * teaches users how "frozen prefix + anchored tail append" preserves Prompt KV Cache hit rates.
 */
export function RememberPrinciplePopover({
  id,
  testId,
  popoverRef,
  onPointerEnter,
  onPointerLeave,
}: RememberPrinciplePopoverProps) {
  return (
    <div
      ref={popoverRef}
      id={id}
      data-sv-toggletip=""
      popover="hint"
      role="tooltip"
      data-testid={testId}
      className="sv-remember-tip"
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <div className="flex items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--sv-border)' }}>
        <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--sv-ink)', fontWeight: 600 }}>
          <Pin size={12} aria-hidden="true" style={{ color: 'var(--sv-amber-ink)' }} />
          让 AI 记住 · 原理与实现
        </span>
        <kbd className="sv-mono text-[10.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
          Esc
        </kbd>
      </div>

      <dl className="m-0 pt-2.5 space-y-2 text-[11.5px] leading-[1.55]">
        <div className="grid grid-cols-[54px_minmax(0,1fr)] gap-x-2">
          <dt style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>作用</dt>
          <dd className="m-0" style={{ color: 'var(--sv-ink-muted)' }}>
            仅对当前会话生效，聊长或触发历史精简后 AI 也不会忘。
          </dd>
        </div>

        <div className="grid grid-cols-[54px_minmax(0,1fr)] gap-x-2">
          <dt style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>插入位置</dt>
          <dd className="m-0" style={{ color: 'var(--sv-ink-muted)' }}>
            开局设好固定在系统前缀；聊到一半增删改时，按修改时间点
            <strong style={{ color: 'var(--sv-ink)' }}>锚定追加在消息流尾部</strong>
            ，绝不回头篡改历史。
          </dd>
        </div>

        <div className="grid grid-cols-[54px_minmax(0,1fr)] gap-x-2">
          <dt style={{ color: 'var(--sv-ink-subtle)', fontWeight: 600 }}>缓存保护</dt>
          <dd className="m-0" style={{ color: 'var(--sv-ink-muted)' }}>
            依靠「冻结前缀 + 尾部锚定追加」，前置系统提示与已发历史对话字节零改动，持续保住 KV Cache 命中率（更快更省）。
          </dd>
        </div>
      </dl>

      {/* Quiet 1-line schematic visual — zero indigo */}
      <div
        className="mt-2.5 pt-2 border-t flex items-center gap-1 text-[10.5px] sv-mono"
        style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
        aria-hidden="true"
      >
        <span
          className="px-1.5 py-0.5 rounded-[4px] truncate"
          style={{ backgroundColor: 'var(--sv-surface)', border: '1px solid var(--sv-border)', color: 'var(--sv-ink-muted)' }}
        >
          冻结前缀
        </span>
        <span>→</span>
        <span
          className="px-1.5 py-0.5 rounded-[4px] truncate"
          style={{ backgroundColor: 'var(--sv-ok-wash)', color: 'var(--sv-ok)', fontWeight: 600 }}
        >
          历史复用缓存
        </span>
        <span>→</span>
        <span
          className="px-1.5 py-0.5 rounded-[4px] truncate"
          style={{
            backgroundColor: 'var(--sv-amber-wash)',
            border: '1px solid var(--sv-amber-border)',
            color: 'var(--sv-amber-ink)',
            fontWeight: 600,
          }}
        >
          尾部锚定追加
        </span>
      </div>
    </div>
  );
}
