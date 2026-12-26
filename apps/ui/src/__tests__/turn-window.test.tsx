import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { TurnStream, type TurnStreamHandle } from '../components/TurnStream';
import type { SessionEntry } from '../core/client';
import { createFixtureClient } from '../core/fixture-client';

function history(count: number): SessionEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: 'r' + i, parent: i ? 'r' + (i - 1) : null, ts: i, type: i % 2 ? 'assistant' : 'user', text: 'row ' + i,
  }));
}

const props = {
  client: createFixtureClient(), sessionJsonlPath: 'test.jsonl', streamingEntryId: null,
  isRunning: false, lastUndoReport: null, selectedTurnIndex: 1, onDismissUndoReport: vi.fn(),
  onSelectTurn: vi.fn(), onForkFromEntry: vi.fn(), onUndoTurn: vi.fn(), onSaveSteerAsRule: vi.fn(),
  onOpenDiff: vi.fn(), onUpdateNotes: vi.fn(), onNotify: vi.fn(), onInspectEntry: vi.fn(),
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The synthetic 72 px row pitch includes spacing. DOMRect excludes margins.
function mockRows(root: HTMLElement, list: HTMLElement, heights = new Map<string, number>()) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const pitch = heights.get(this.dataset.entryId ?? '') ?? 72;
    const margin = parseFloat(this.style.marginBlockStart) || 0;
    return new DOMRect(0, this === list ? -root.scrollTop : 0, 800, pitch - margin);
  });
}

it('bounds mounted rows, locates a folded read offscreen, and resets on session switch', () => {
  const entries = history(10000);
  entries[1] = { id: 'r1', parent: 'r0', ts: 1, type: 'assistant', tool_calls: [{ id: 'x', name: 'read', args: {} }] };
  entries[2] = { id: 'r2', parent: 'r1', ts: 2, type: 'tool_result', call_id: 'x', ok: true, summary: 'folded' };
  entries[3] = { id: 'r3', parent: 'r2', ts: 3, type: 'tool_result', call_id: 'y', ok: true, summary: 'target' };
  const ref = createRef<TurnStreamHandle>();
  const view = (id: string, rows: SessionEntry[]) => <TurnStream ref={ref} {...props} sessionId={id} entries={rows} />;
  const { container, rerender } = render(view('one', entries));
  const mounted = () => container.querySelectorAll('li[data-entry-id]');
  expect(mounted().length).toBeLessThan(40);
  expect(screen.getByText('row 9999').closest('li')).toHaveAttribute('aria-posinset', '9998');
  expect(screen.queryByText('row 0')).toBeNull();
  const align = vi.fn();
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: align });
  try {
    act(() => ref.current?.reveal('r3'));
    expect(screen.getByText('target').closest('li')).toHaveAttribute('aria-posinset', '2');
    expect(document.activeElement?.closest('[data-trace-id]')).toHaveAttribute('data-trace-id', 'r3');
    expect(align).toHaveBeenCalledOnce();
    // The model's request has no standalone row when all its calls folded.
    act(() => ref.current?.reveal('r1'));
    expect(document.activeElement?.closest('[data-trace-id]')).toHaveAttribute('data-trace-id', 'r2');
    expect(align).toHaveBeenCalledTimes(2);
    expect(mounted().length).toBeLessThan(40);
    rerender(view('two', history(150)));
    expect(screen.getByText('row 149')).toBeInTheDocument();
    expect(screen.queryByText('row 0')).toBeNull();
    rerender(view('three', history(8)));
    expect(mounted()).toHaveLength(8);
    expect(mounted()[0].parentElement?.style.paddingBlock).toBe('');
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

it('preserves an unpinned anchor through row height changes and new messages', () => {
  const entries = history(1200);
  const view = (rows: SessionEntry[]) => <TurnStream {...props} sessionId="stream" entries={rows} />;
  const { rerender, container } = render(view(entries));
  const root = screen.getByTestId('turn-stream-scroller');
  const ol = container.querySelector('ol')!;
  const heights = new Map<string, number>();
  Object.defineProperties(root, {
    clientHeight: { value: 600 },
    scrollHeight: { get: () => 72 * entries.length + 48 },
  });
  mockRows(root, ol, heights);
  fireEvent.scroll(root, { target: { scrollTop: root.scrollHeight - 600 } });
  fireEvent.scroll(root, { target: { scrollTop: 600 * 72 + 8 } });
  expect(screen.getByText('row 600')).toBeInTheDocument();
  expect(screen.queryByText('row 1199')).toBeNull();
  heights.set('r599', 167);
  heights.set('r601', 254);
  rerender(view(history(1202)));
  expect(root.scrollTop).toBe(600 * 72 + 8 + 95);
  fireEvent.click(screen.getByTestId('scroll-to-bottom-btn'));
  expect(screen.getByText('row 1201')).toBeInTheDocument();
  expect(screen.queryByText('row 600')).toBeNull();
});

it('keeps a normal list through 40 rows and restores it when a branch gets shorter', () => {
  const view = (size: number) => <TurnStream {...props} sessionId="fork" entries={history(size)} />;
  const { container, rerender } = render(view(40));
  const list = container.querySelector('ol')!;
  expect(list.children).toHaveLength(40);
  expect(list.style.paddingBlock).toBe('');
  rerender(view(41));
  expect(list.children.length).toBeLessThan(41);
  expect(list.lastElementChild).toHaveAttribute('aria-setsize', '41');
  expect(list.lastElementChild).toHaveAttribute('aria-posinset', '41');
  rerender(view(12));
  expect(list.children).toHaveLength(12);
  expect(list.style.paddingBlock).toBe('');
  expect(list.firstElementChild).toHaveAttribute('aria-posinset', '1');
  expect(list.lastElementChild).toHaveAttribute('aria-setsize', '12');
});

function readingView(count: number) {
  const ref = createRef<TurnStreamHandle>();
  const view = (size: number) => <TurnStream {...props} ref={ref} sessionId="selection" entries={history(size)} />;
  const { container, rerender } = render(view(count));
  const root = screen.getByTestId('turn-stream-scroller');
  const list = container.querySelector('ol')!;
  Object.defineProperties(root, {
    clientHeight: { value: 600 },
    scrollHeight: { get: () => 72 * count },
  });
  mockRows(root, list);
  const scroll = (index: number) => fireEvent.scroll(root, { target: { scrollTop: index * 72 } });
  scroll(count - 9);
  return { ref, list, root, scroll, resize: (size: number) => { count = size; rerender(view(size)); } };
}

it('keeps the reading position and native selection when the first virtual row arrives', () => {
  const { root, scroll, resize } = readingView(40);
  scroll(3);
  const selected = screen.getByText('row 4');
  const selection = window.getSelection()!;
  selection.selectAllChildren(selected);
  try {
    resize(41);
    expect(root.scrollTop).toBe(3 * 72);
    expect(screen.getByText('row 4')).toBe(selected);
    expect(selection.toString()).toBe('row 4');
    expect(screen.queryByText('row 40')).toBeNull();
  } finally {
    selection.removeAllRanges();
  }
});

it('keeps selection and focus at the head when the reader returns to the tail before row 41', () => {
  const { scroll, resize } = readingView(40);
  scroll(0);
  const selected = screen.getByText('row 2');
  const control = screen.getByText('row 4').closest('li')!.querySelector('button')!;
  control.focus();
  const selection = window.getSelection()!;
  selection.selectAllChildren(selected);
  try {
    scroll(31);
    resize(41);
    expect(screen.getByText('row 2')).toBe(selected);
    expect(selection.toString()).toBe('row 2');
    expect(document.activeElement).toBe(control);
    expect(screen.getByText('row 40')).toBeInTheDocument();
  } finally {
    selection.removeAllRanges();
  }
});

it('bounds the mounted list even while the entire document is selected', () => {
  const { list, scroll } = readingView(2000);
  const selection = window.getSelection()!;
  selection.selectAllChildren(document.body);
  try {
    for (let index = 0; index < 600; index += 24) {
      scroll(index);
      expect(list.children.length).toBeLessThan(40);
    }
  } finally {
    selection.removeAllRanges();
  }
});

it('does not snap small upward movements back on a text update or a height change', () => {
  const { root, scroll, resize } = readingView(120);
  const tail = root.scrollHeight - root.clientHeight;
  scroll(tail / 72);
  scroll((tail - 20) / 72);
  resize(120);
  expect(root.scrollTop).toBe(tail - 20);
  resize(121);
  expect(root.scrollTop).toBe(tail - 20);
  expect(screen.getByTestId('scroll-to-bottom-btn')).toBeInTheDocument();
});

it('respects an upward scroll already applied by the browser before its scroll event', () => {
  const { root, scroll, resize } = readingView(120);
  const tail = root.scrollHeight - root.clientHeight;
  scroll(tail / 72);
  root.scrollTop = tail - 20;
  resize(121);
  expect(root.scrollTop).toBe(tail - 20);
  fireEvent.scroll(root);
  expect(screen.getByTestId('scroll-to-bottom-btn')).toBeInTheDocument();
});

it('keeps selected rows but not the intervening history, and releases them on deselection', () => {
  const { list, scroll } = readingView(1200);
  scroll(200);
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStartBefore(screen.getByText('row 200'));
  range.setEndAfter(screen.getByText('row 202'));
  selection.removeAllRanges();
  selection.addRange(range);
  const text = selection.toString();
  try {
    scroll(950);
    expect(screen.getByText('row 950')).toBeInTheDocument();
    expect(selection.toString()).toBe(text);
    expect(text).toContain('row 201');
    expect(screen.queryByText('row 600')).toBeNull();
    expect(list.children.length).toBeLessThan(40);
  } finally {
    selection.removeAllRanges();
  }
  fireEvent(document, new Event('selectionchange'));
  expect(screen.queryByText('row 200')).toBeNull();
  expect(screen.getByText('row 950')).toBeInTheDocument();
  expect(list.children.length).toBeLessThan(40);
});

it('keeps keyboard focus offscreen without mounting the gap', () => {
  const { list, scroll } = readingView(800);
  scroll(100);
  const control = screen.getByText('row 100').closest('li')!.querySelector('button')!;
  control.focus();
  scroll(650);
  expect(document.activeElement).toBe(control);
  expect(list.children.length).toBeLessThan(40);
  expect(screen.queryByText('row 350')).toBeNull();
  act(() => control.blur());
  expect(screen.queryByText('row 100')).toBeNull();
});

it('clears a stale conversation selection on an explicit jump back to the tail', () => {
  const { scroll } = readingView(360);
  scroll(70);
  const selection = window.getSelection()!;
  selection.selectAllChildren(screen.getByText('row 70'));
  fireEvent.click(screen.getByTestId('scroll-to-bottom-btn'));
  expect(selection.rangeCount).toBe(0);
  expect(screen.getByText('row 359')).toBeInTheDocument();
});

it('finishes a Porthole jump even if WebKit emits selectionchange before the target mounts', () => {
  const { ref, root, scroll } = readingView(600);
  scroll(30);
  const selection = window.getSelection()!;
  selection.selectAllChildren(screen.getByText('row 30'));
  scroll(480);
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  const align = vi.fn(function (this: HTMLElement) {
    root.scrollTop = this.dataset.entryId === 'r599' ? root.scrollHeight - root.clientHeight : 100 * 72;
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: align });
  try {
    act(() => {
      ref.current?.reveal('r100');
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(align).toHaveBeenCalledOnce();
    expect(screen.getByText('row 100')).toBeInTheDocument();
    expect(screen.queryByText('row 480')).toBeNull();
    expect(selection.rangeCount).toBe(0);
    expect(screen.getByTestId('scroll-to-bottom-btn')).toBeInTheDocument();
    // An already visible last row produces no additional scroll event.
    scroll((root.scrollHeight - root.clientHeight) / 72);
    act(() => ref.current?.reveal('r599'));
    expect(screen.queryByTestId('scroll-to-bottom-btn')).toBeNull();
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});
