import type { KeyboardEvent } from 'react';

/**
 * WAI-ARIA APG tablist keyboard model (automatic activation):
 * ←/→ move to the previous/next tab (wrapping), Home/End jump to the ends.
 * The focused tab is activated via click() so callers keep a single onClick path.
 * stopPropagation keeps global ←/→ turn navigation from also firing.
 */
export function handleTabListKeyDown(e: KeyboardEvent<HTMLElement>): void {
  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(e.key)) return;

  const tabs = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])'),
  );
  if (tabs.length === 0) return;
  const current = tabs.findIndex((t) => t === document.activeElement);
  const from = current === -1 ? tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true') : current;
  const base = from === -1 ? 0 : from;

  let next = base;
  if (e.key === 'ArrowLeft') next = (base - 1 + tabs.length) % tabs.length;
  else if (e.key === 'ArrowRight') next = (base + 1) % tabs.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = tabs.length - 1;

  e.preventDefault();
  e.stopPropagation();
  const target = tabs[next];
  target.focus();
  if (target.getAttribute('aria-selected') !== 'true') target.click();
}
