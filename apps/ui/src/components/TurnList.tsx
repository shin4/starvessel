import { useEffectEvent, useLayoutEffect, type ReactElement, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { rowIndex, selectedRow } from './useTurnWindow';

type RenderRow = (index: number, copying: boolean) => ReactElement | string;

// A DOM Range skips virtual gaps. On an explicit copy, keep the partial ends
// and use the same row renderer for the middle so folded/private fields stay
// hidden. Never mount the full selection in the scrollable conversation.
function copyRange(range: Range, first: HTMLElement, last: HTMLElement, render: RenderRow) {
  const host = document.createElement('ol');
  host.className = 'sv-copy-rows';
  host.inert = true;
  document.body.append(host);
  const edge = range.cloneRange();
  const parts: string[] = [];
  try {
    edge.setEndAfter(first);
    host.replaceChildren(edge.cloneContents());
    parts.push(host.innerText);
    const root = createRoot(host);
    try {
      const end = rowIndex(last);
      for (let i = rowIndex(first) + 1; i < end; i += 32) {
        const chunk = Array.from({ length: Math.min(32, end - i) }, (_, j) => render(i + j, true));
        const rich = chunk.filter(row => typeof row !== 'string');
        if (rich.length) flushSync(() => root.render(rich));
        let j = 0;
        for (const row of chunk) {
          parts.push(typeof row === 'string' ? row : (host.children[j++] as HTMLElement).innerText);
        }
      }
    } finally {
      root.unmount();
    }
    edge.setEnd(range.endContainer, range.endOffset);
    edge.setStartBefore(last);
    host.replaceChildren(edge.cloneContents());
    parts.push(host.innerText);
    return parts.join('\n');
  } finally {
    host.remove();
  }
}

export function TurnList({ ref, indices, children }: {
  ref: RefObject<HTMLOListElement | null>; indices: number[]; children: RenderRow;
}) {
  // WebKit can dispatch copy at the document instead of the selected row.
  const copy = useEffectEvent((event: ClipboardEvent) => {
    const sel = window.getSelection();
    if (!event.clipboardData || event.defaultPrevented || !sel?.rangeCount || sel.isCollapsed) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]')) return;
    const range = sel.getRangeAt(0);
    const first = selectedRow(range.startContainer);
    const last = selectedRow(range.endContainer);
    if (!first || !last || first.parentElement !== ref.current || last.parentElement !== ref.current) return;
    const from = rowIndex(first), to = rowIndex(last);
    if (to - from === indices.indexOf(to) - indices.indexOf(from)) return;
    event.clipboardData.setData('text/plain', copyRange(range, first, last, children));
    event.preventDefault();
  });
  const hasGap = indices.length > 1 && indices.at(-1)! - indices[0] >= indices.length;
  useLayoutEffect(() => {
    if (!hasGap) return;
    document.addEventListener('copy', copy);
    return () => document.removeEventListener('copy', copy);
  }, [hasGap]);
  return <ol ref={ref} className="m-0 p-0 list-none flex flex-col">{indices.map(i => children(i, false))}</ol>;
}
