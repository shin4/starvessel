import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { FileChangeItem } from '../core/client';
import { useDialogLightDismiss } from '../hooks/useDialogLightDismiss';
import { useT } from '../i18n';

export interface DiffDialogProps {
  change: FileChangeItem | null;
  onClose: () => void;
}

/**
 * One monochrome diff line: added lines sit on a surface row; removed lines fade and
 * strike through their text only (never the marker or the indentation).
 */
export function DiffLine({ line, inset }: { line: string; inset?: number }) {
  const isAdd = line.startsWith('+') && !line.startsWith('+++');
  const isDel = line.startsWith('-') && !line.startsWith('---');
  const isMeta = line.startsWith('@@') || line.startsWith('+++') || line.startsWith('---');
  const style = {
    paddingInline: inset,
    color: isMeta ? 'var(--sv-ink-subtle)' : undefined,
  };
  if (isDel) {
    const body = line.slice(1);
    const indent = body.length - body.trimStart().length;
    return (
      <span className="sv-diff-line" data-kind="del" style={style}>
        −{body.slice(0, indent)}
        <s>{body.slice(indent)}</s>
      </span>
    );
  }
  return (
    <span className="sv-diff-line" data-kind={isAdd ? 'add' : undefined} style={style}>
      {line || ' '}
    </span>
  );
}

export function DiffDialog({ change, onClose }: DiffDialogProps) {
  const t = useT().diffDialog;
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
          <div className="h-12 pl-4 pr-2 border-b flex items-center justify-between gap-3" style={{ borderColor: 'var(--sv-border)' }}>
            <div className="flex items-baseline gap-3 min-w-0">
              <h1 id="sv-diff-title" className="m-0 sv-mono text-[13px] truncate" style={{ fontWeight: 600 }}>
                {change.path}
              </h1>
              <span className="sv-num text-xs shrink-0" style={{ color: 'var(--sv-ink-muted)' }}>
                +{change.added} −{change.removed}
              </span>
            </div>
            <button type="button" className="sv-btn sv-btn-ghost sv-btn-icon" aria-label={t.close} onClick={onClose}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>
          {/* Monochrome diff: added lines sit on a surface row, removed lines fade and strike through */}
          <pre className="sv-diff m-0 py-3 overflow-x-auto max-h-[60vh]" style={{ marginBlockStart: 0, fontSize: '0.75rem' }}>
            {lines.map((line, idx) => (
              <DiffLine key={idx} line={line} inset={16} />
            ))}
          </pre>
          <p className="m-0 px-4 py-2.5 border-t text-[11.5px]" style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}>
            {t.undoNote}
          </p>
        </div>
      )}
    </dialog>
  );
}
