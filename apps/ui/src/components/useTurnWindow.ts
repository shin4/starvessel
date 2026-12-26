import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';

// Keep native list flow and text selection. Padding stands in for unmounted
// rows. Short conversations need neither estimates nor measurement.
const MIN_ROWS = 40;
const OVERSCAN = 6;
const ESTIMATE = 72;
const INITIAL_ROWS = 24;
const NONE: number[] = [];
type RowRange = { session: string; start: number; end: number; kept: number[] };
type Row = { id: string };

// When jumping deliberately, WebKit can transfer an orphaned selection to
// unrelated text. Leave selections in other parts of the desk alone.
function clearListSelection(list: HTMLOListElement | null) {
  const selection = window.getSelection();
  if (selection && list?.contains(selection.anchorNode) && list.contains(selection.focusNode)) {
    selection.removeAllRanges();
  }
}

export function selectedRow(node: Node) {
  return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('li[data-entry-id]');
}

export const rowIndex = (row: Element) => Number(row.getAttribute('aria-posinset')) - 1;

// Preserve a short selection intact. For a long selection only the endpoints
// need live nodes. A document-wide Select All must not pin each passing row.
function retainedRows(list: HTMLOListElement, start: number, end: number) {
  const selection = window.getSelection();
  const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  const focus = document.activeElement;
  if (!range && !list.contains(focus)) return NONE;
  const kept: number[] = [];
  const first = range && selectedRow(range.startContainer);
  const last = range && selectedRow(range.endContainer);
  const short = first && last && rowIndex(last) - rowIndex(first) < INITIAL_ROWS;
  for (const child of list.children) {
    const i = rowIndex(child);
    if (i >= start && i < end) continue;
    if (child.contains(focus) || child === first || child === last || (short && range?.intersectsNode(child))) {
      kept.push(i);
    }
  }
  return kept;
}

function indexAt(offsets: Float64Array, y: number) {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function useTurnWindow(
  rows: Row[], session: string, scroller: RefObject<HTMLDivElement | null>,
  pinned: RefObject<boolean>, lastTop: RefObject<number>,
) {
  const list = useRef<HTMLOListElement>(null);
  const sizes = useMemo(() => new Map<string, number>(), [session]);
  const geometry = useRef({ session, offsets: new Float64Array(1), rows: [] as Row[], inset: 0, extent: -1 });
  const onResize = useRef<() => void>(undefined);
  const [range, setRange] = useState<RowRange | null>(null);
  const pending = useRef<{ session: string; align: () => void } | null>(null);
  const count = rows.length;
  const enabled = count > MIN_ROWS;
  const current = range?.session === session && range.start < count ? range : null;
  const start = !enabled ? 0 : current?.start ?? Math.max(0, count - INITIAL_ROWS);
  const end = !enabled || !current ? count : Math.min(count, current.end);
  const kept = enabled && current ? current.kept : NONE;
  const indices = useMemo(() => [
    ...kept.filter(i => i < start),
    ...Array.from({ length: end - start }, (_, i) => start + i),
    ...kept.filter(i => i >= end && i < count),
  ], [start, end, kept, count]);

  const update = useCallback(() => {
    const root = scroller.current;
    const ol = list.current;
    // A selectionchange from an explicit jump can arrive before React has
    // committed the target. Don't replace that request with the old viewport.
    if (!root || !ol || !root.clientHeight || pending.current) return;
    if (!enabled) {
      // Measure the previous list once at the threshold, even when a reader
      // has scrolled back down without clearing a selection or keyboard focus.
      if (count && (!current || current.start !== 0 || current.end !== MIN_ROWS)) {
        setRange({ session, start: 0, end: MIN_ROWS, kept: NONE });
      }
      return;
    }
    const y = root.getBoundingClientRect().top - ol.getBoundingClientRect().top;
    const { offsets } = geometry.current;
    const first = indexAt(offsets, y);
    const last = indexAt(offsets, y + root.clientHeight);
    // Refill a few rows at a time instead of committing on every scroll tick.
    const stable = (start === 0 || first - start >= 2) && (end === count || end - last >= 3)
      && first - start <= OVERSCAN * 2 && end - last <= OVERSCAN * 2 + 1;
    if (stable && !kept.length) return;
    const lo = stable ? start : Math.max(0, first - OVERSCAN);
    const hi = stable ? end : Math.min(count, last + 1 + OVERSCAN);
    const retain = retainedRows(ol, lo, hi);
    if (lo !== start || hi !== end || retain.length !== kept.length || retain.some((v, i) => v !== kept[i])) {
      setRange({ session, start: lo, end: hi, kept: retain });
    }
  }, [count, current, enabled, end, kept, scroller, session, start]);

  useLayoutEffect(() => {
    if (!kept.length) return;
    document.addEventListener('selectionchange', update);
    document.addEventListener('focusout', update);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('focusout', update);
    };
  }, [kept, update]);

  useLayoutEffect(() => {
    const ol = list.current;
    const root = scroller.current;
    if (!ol || !root) return;
    const request = pending.current;
    pending.current = null;
    if (!enabled) {
      onResize.current = undefined;
      ol.style.paddingBlock = '';
      if (geometry.current.rows.length) {
        for (const child of ol.children) (child as HTMLElement).style.marginBlockEnd = '';
      }
      geometry.current = { session, offsets: new Float64Array(1), rows: [], inset: 0, extent: -1 };
      if (request?.session === session) request.align();
      update();
      return;
    }
    const pad = (offsets: Float64Array) => {
      const after = offsets[count] - offsets[indices[indices.length - 1] + 1];
      ol.style.paddingBlock = offsets[indices[0]] + 'px ' + after + 'px';
      for (let i = 0; i < indices.length; i++) {
        const gap = i + 1 < indices.length ? offsets[indices[i + 1]] - offsets[indices[i] + 1] : 0;
        (ol.children[i] as HTMLElement).style.marginBlockEnd = gap ? gap + 'px' : '';
      }
    };
    // Replace the removed rows with their measured space before any read can
    // flush layout. Otherwise WebKit clamps scrollTop when a tall row leaves.
    if (geometry.current.rows.length === count) pad(geometry.current.offsets);
    const measure = () => {
      if (!root.clientHeight) return; // A hidden row's margin alone is not its height.
      // Anchor to the position before notes or the undo banner changed height.
      const top = root.scrollTop;
      const inset = ol.getBoundingClientRect().top - root.getBoundingClientRect().top + top;
      const prev = geometry.current;
      const y = top - prev.inset;
      // The browser can clamp the old bottom when the generating marker
      // disappears, before padding for the next row has been installed.
      const beforePadding = root.scrollHeight - root.clientHeight;
      const anchor = indexAt(prev.offsets, y);
      const anchorTop = prev.offsets[anchor];
      // Text deltas replace the array even when all row IDs stay in place.
      // Reuse the measured prefix and only rewrite offsets after a change.
      let changed = 0;
      if (prev.session === session && prev.rows === rows) changed = count;
      else if (prev.session === session) {
        while (changed < count && prev.rows[changed]?.id === rows[changed].id) changed++;
      }
      for (let i = 0; i < indices.length; i++) {
        const id = rows[indices[i]].id;
        // Flex items have non-collapsing top margins. Preserve the original
        // click target and scrollIntoView position by counting them separately.
        const child = ol.children[i];
        const height = child.getBoundingClientRect().height + (parseFloat(getComputedStyle(child).marginBlockStart) || 0);
        if (height > 0 && sizes.get(id) !== height) {
          sizes.set(id, height);
          changed = Math.min(changed, indices[i]);
        }
      }
      let offsets = prev.offsets;
      if (prev.rows.length !== count) {
        offsets = new Float64Array(count + 1);
        offsets.set(prev.offsets.subarray(0, changed + 1));
      }
      for (let i = changed; i < count; i++) {
        offsets[i + 1] = offsets[i] + (sizes.get(rows[i].id) ?? ESTIMATE);
      }
      let extent = beforePadding;
      if (changed < count || prev.rows.length !== count) {
        pad(offsets);
        extent = root.scrollHeight - root.clientHeight;
      }
      geometry.current = { session, rows, offsets, inset, extent };
      if (pinned.current) {
        // The user's upward movement can precede the scroll event by a frame.
        const movedUp = top < Math.min(lastTop.current, prev.extent, beforePadding) - 1;
        if (!movedUp && (extent !== prev.extent || extent > beforePadding) && root.scrollTop < extent) {
          root.scrollTop = extent;
          lastTop.current = root.scrollTop;
        }
      } else if (y > 0 && prev.session === session && prev.rows[anchor] && (changed <= anchor || inset !== prev.inset)) {
        const id = prev.rows[anchor].id;
        const next = rows[anchor]?.id === id ? anchor : rows.findIndex(r => r.id === id);
        const shift = next < 0 ? 0 : inset - prev.inset + offsets[next] - anchorTop;
        if (shift) {
          root.scrollTop += shift;
          lastTop.current = root.scrollTop;
        }
      }
    };
    measure();
    if (request?.session === session) request.align();
    update();
    onResize.current = () => { measure(); update(); };
  }, [rows, count, enabled, indices, session, sizes, pinned, lastTop, scroller, update]);

  // Keep the observer alive across chunks in the same visible window.
  useLayoutEffect(() => {
    const ol = list.current;
    const root = scroller.current;
    if (!enabled || !ol || !root || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => onResize.current?.());
    observer.observe(root);
    if (ol.parentElement) observer.observe(ol.parentElement);
    observer.observe(ol);
    for (const row of ol.children) observer.observe(row);
    return () => observer.disconnect();
  }, [indices, enabled, scroller, session]);

  const reveal = useCallback((index: number, align: () => void) => {
    if (enabled) clearListSelection(list.current);
    pending.current = { session, align };
    setRange({ session, start: enabled ? Math.max(0, index - OVERSCAN) : 0,
      end: enabled ? Math.min(count, index + 1 + OVERSCAN) : MIN_ROWS, kept: NONE });
  }, [count, enabled, session]);
  const tail = useCallback(() => {
    clearListSelection(list.current);
    pending.current = null;
    // A window swap can clamp scrollTop before the last rows mount. For an
    // explicit jump, align to their measured bottom even if its height is unchanged.
    geometry.current.extent = -1;
    setRange(null);
  }, []);

  return { list, enabled, indices, update, reveal, tail };
}
