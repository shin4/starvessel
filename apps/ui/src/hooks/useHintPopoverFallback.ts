import { useEffect } from 'react';

/**
 * Safari/WebKit fallback for `popover="hint"` toggletips (per modern-web-guidance/tooltip).
 *
 * Browsers that do not recognize `popover="hint"` parse it as `popover="manual"`, which would
 * prevent light-dismiss on outside click or Escape. When feature detection reports `"hint"` is
 * unsupported, this listener upgrades click-triggered `[data-sv-toggletip]` popovers to `"auto"`
 * right before they open so light-dismiss and Escape work reliably on macOS WKWebView.
 */
export function useHintPopoverFallback() {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const probe = document.createElement('div');
    probe.popover = 'hint';
    if (probe.popover === 'hint') return;

    const onBeforeToggle = (event: Event) => {
      const toggleEvent = event as ToggleEvent;
      if (toggleEvent.newState !== 'open') return;
      const target = toggleEvent.target;
      if (
        target instanceof HTMLElement &&
        target.hasAttribute('data-sv-toggletip') &&
        target.getAttribute('popover') === 'hint'
      ) {
        target.popover = 'auto';
      }
    };

    document.addEventListener('beforetoggle', onBeforeToggle, true);
    return () => document.removeEventListener('beforetoggle', onBeforeToggle, true);
  }, []);
}
