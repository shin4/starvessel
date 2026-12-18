import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { FileChangeItem } from '../core/client';
import { useDialogLightDismiss } from '../hooks/useDialogLightDismiss';

export interface DiffDialogProps {
  change: FileChangeItem | null;
  onClose: () => void;
}

export function DiffDialog({ change, onClose }: DiffDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useDialogLightDismiss(dialogRef);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (change && !dialog.open) {
      dialog.showModal();
    } else if (!change && dialog.open) {
      dialog.close();
    }
  }, [change]);

  const lines = (change?.diffPreview ?? '').split('\n');

  return (
    <dialog
      ref={dialogRef}
      className="sv-dialog"
      style={{ maxInlineSize: 'min(720px, 94vw)' }}
      aria-labelledby="sv-diff-title"
      closedby="any"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      {change && (
        <div>
          <div
            className="px-4 py-3 border-b flex items-center justify-between gap-2"
            style={{ borderColor: 'var(--sv-border)' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <h1 id="sv-diff-title" className="m-0 sv-mono text-sm truncate" style={{ fontWeight: 600 }}>
                {change.path}
              </h1>
              <span className="sv-mono sv-tabular text-xs" style={{ color: 'var(--sv-ok)' }}>
                +{change.added}
              </span>
              <span className="sv-mono sv-tabular text-xs" style={{ color: 'var(--sv-danger)' }}>
                -{change.removed}
              </span>
            </div>
            <button type="button" className="sv-btn sv-btn-ghost" aria-label="关闭 Diff 预览" onClick={onClose}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>
          <pre
            className="m-0 p-3 overflow-x-auto max-h-[60vh] text-xs leading-[1.55]"
            style={{ backgroundColor: 'var(--sv-bg)' }}
          >
            {lines.map((line, idx) => {
              const isAdd = line.startsWith('+') && !line.startsWith('+++');
              const isDel = line.startsWith('-') && !line.startsWith('---');
              const isHunk = line.startsWith('@@');
              return (
                <div
                  key={idx}
                  className="px-2 rounded-[2px]"
                  style={{
                    backgroundColor: isAdd
                      ? 'var(--sv-ok-wash)'
                      : isDel
                        ? 'var(--sv-danger-wash)'
                        : 'transparent',
                    color: isAdd
                      ? 'var(--sv-ok)'
                      : isDel
                        ? 'var(--sv-danger)'
                        : isHunk
                          ? 'var(--sv-amber-ink)'
                          : 'var(--sv-ink)',
                  }}
                >
                  {line || ' '}
                </div>
              );
            })}
          </pre>
        </div>
      )}
    </dialog>
  );
}
