import { useEffect, useRef, useState } from 'react';

export interface FpsStats {
  fps: number;
  p95FrameMs: number;
  paused: boolean;
}

/**
 * Lightweight requestAnimationFrame FPS meter for M0-1 200 tok/s streaming gate.
 * Automatically pauses when the window/tab is hidden (`visibilitychange`).
 */
export function useFpsMeter(enabled: boolean): FpsStats {
  const [stats, setStats] = useState<FpsStats>({ fps: 60, p95FrameMs: 16.7, paused: !enabled });
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof requestAnimationFrame === 'undefined') {
      setStats((prev) => ({ ...prev, paused: true }));
      return;
    }

    let lastTime = performance.now();
    let lastReport = lastTime;
    const frameDeltas: number[] = [];

    const stopLoop = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };

    const tick = (now: number) => {
      const dt = now - lastTime;
      lastTime = now;
      if (dt > 0 && dt < 250) {
        frameDeltas.push(dt);
      }

      if (now - lastReport >= 400 && frameDeltas.length > 0) {
        const sorted = [...frameDeltas].sort((a, b) => a - b);
        const avg = frameDeltas.reduce((acc, v) => acc + v, 0) / frameDeltas.length;
        const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
        setStats({
          fps: Math.min(240, Math.round(1000 / Math.max(1, avg))),
          p95FrameMs: Math.round(p95 * 10) / 10,
          paused: false,
        });
        frameDeltas.length = 0;
        lastReport = now;
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopLoop();
        setStats((prev) => ({ ...prev, paused: true }));
      } else {
        lastTime = performance.now();
        lastReport = lastTime;
        frameDeltas.length = 0;
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    if (document.visibilityState !== 'hidden') {
      rafRef.current = requestAnimationFrame(tick);
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      stopLoop();
    };
  }, [enabled]);

  return stats;
}
