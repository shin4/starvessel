import { useEffect, useState } from 'react';
import { useT } from '../i18n';

export interface StatusFilamentProps {
  state: 'idle' | 'active' | 'paused';
  label?: string;
}

/**
 * 2px top-edge hairline status filament — SOLE looping animation in the entire UI.
 * Automatically pauses when the document is hidden (`visibilitychange`) and stays
 * static under `prefers-reduced-motion: reduce`.
 */
export function StatusFilament({ state, label }: StatusFilamentProps) {
  const t = useT().common;
  const [backgrounded, setBackgrounded] = useState(
    () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      setBackgrounded(document.visibilityState === 'hidden');
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  return (
    <div
      className="sv-filament-track"
      data-state={state}
      data-backgrounded={backgrounded ? 'true' : 'false'}
      role="progressbar"
      aria-label={label ?? t.taskStatus}
      aria-busy={state === 'active'}
      aria-hidden={state === 'idle'}
    >
      <div className="sv-filament-bar" />
    </div>
  );
}
