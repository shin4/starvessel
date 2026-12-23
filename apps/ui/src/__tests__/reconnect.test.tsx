import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SessionEntry } from '../core/bindings';
import { App } from '../App';
import { createFixtureClient } from '../core/fixture-client';

it('never exposes the diagnostic bench or writes a key on the desktop, even with ?spike=1', async () => {
  const fixture = createFixtureClient();
  const set = vi.fn();
  const client = { ...fixture, mode: 'tauri' as const, host: { ...fixture.host, keychain: { ...fixture.host.keychain, set } } };
  window.history.replaceState(null, '', '/?spike=1');
  try {
    render(<App client={client} />);
    await screen.findByRole('heading', { name: '重构 JWT 刷新逻辑' });
    expect(screen.queryByTestId('m0-spike-panel')).toBeNull();
    expect(screen.queryByText('测试写入')).toBeNull();
    expect(set).not.toHaveBeenCalled();
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

it('requires two distinct Esc presses to cancel a live stream, even immediately after startup', async () => {
  const fixture = createFixtureClient();
  const cancelRun = vi.fn(fixture.cancelRun);
  const subscribe = vi.fn(fixture.subscribe);
  render(<App client={{ ...fixture, subscribe, cancelRun }} />);
  await waitFor(() => expect(subscribe).toHaveBeenCalled());
  const [id, , emit] = subscribe.mock.calls.at(-1)!;
  act(() => emit({ kind: 'loop_beat', sessionId: id,
    beat: { turnIndex: 1, stepIndex: 1, stage: 'reason', state: 'reasoning', headline: '生成中' } }));
  const escape = (timeStamp: number, repeat = false) => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', repeat });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    fireEvent(window, event);
  };
  escape(100);
  escape(110, true);
  expect(cancelRun).not.toHaveBeenCalled();
  escape(800);
  expect(cancelRun).not.toHaveBeenCalled();
  await act(async () => { escape(1000); });
  expect(cancelRun).toHaveBeenCalledExactlyOnceWith(id);
});

describe('Lost daemon', () => {
  it('resubscribes and forks at the last durable entry after cancellation', async () => {
    const fixture = createFixtureClient();
    const entries: SessionEntry[] = [
      { type: 'user', id: 'question', ts: 1, parent: null, text: '开始' },
      { type: 'assistant', id: 'answer', ts: 2, parent: 'question', text: '处理中' },
      { type: 'tool_result', id: 'temporary', ts: 2, parent: 'answer', synthetic: true },
      { type: 'meta', id: 'receipt', ts: 3, parent: 'answer', queued_kind: 'follow_up', text: '已取消' },
    ];
    const subscribe = vi.fn(fixture.subscribe);
    const forkSession = vi.fn(async () => entries[0]!);
    const client = { ...fixture, openSession: async () => entries, subscribe, forkSession };
    // subscribe runs before React commits the entries and updates the shortcut handler.
    await act(async () => { render(<App client={client} />); });
    expect(subscribe).toHaveBeenCalledWith(expect.any(String), 'answer', expect.any(Function));
    const [sessionId, , emit] = subscribe.mock.calls[0];
    const fork = () => act(async () => {
      fireEvent.keyDown(window, { key: 'F', shiftKey: true, ctrlKey: true });
    });
    await fork();
    expect(forkSession).toHaveBeenLastCalledWith(sessionId, 'answer');
    act(() => {
      emit({ kind: 'delta', sessionId, delta: { kind: 'text_delta', entryId: 'partial', chunk: '片段' } });
      emit({ kind: 'delta', sessionId, delta: { kind: 'stream_done', entryId: 'partial' } });
    });
    await fork();
    expect(forkSession).toHaveBeenCalledTimes(2);
    expect(forkSession).toHaveBeenLastCalledWith(sessionId, 'answer');
    const entry: SessionEntry = { type: 'assistant', id: 'partial', ts: 4, parent: 'answer', text: '完成' };
    act(() => emit({ kind: 'delta', sessionId, delta: { kind: 'entry_added', entry } }));
    await fork();
    expect(forkSession).toHaveBeenLastCalledWith(sessionId, 'partial');
  });

  it('keeps the draft, then reopens and resubscribes after a retry', async () => {
    const fixture = createFixtureClient();
    let disconnect = () => {};
    let online = true;
    const guard = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
      vi.fn(async (...args: A) => {
        if (!online) throw new Error('星舟服务未连接');
        return fn(...args);
      });
    const subscribe = guard(fixture.subscribe);
    const reconnect = vi.fn(async () => {});
    const client = {
      ...fixture,
      listSessions: guard(fixture.listSessions),
      openSession: guard(fixture.openSession),
      subscribe,
      reconnect,
      onDisconnect: (handler: () => void) => {
        disconnect = handler;
        return () => {};
      },
    };
    render(<App client={client} />);
    await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));

    online = false;
    act(() => disconnect());
    expect(screen.getByTestId('desk-error-banner')).toBeInTheDocument();
    // The daemon that asked is gone, so its question must go too.
    expect(screen.queryByTestId('confirm-card-full')).not.toBeInTheDocument();
    const composer = await screen.findByTestId('composer-textarea');
    fireEvent.change(composer, { target: { value: '断线时写的草稿' } });
    expect(screen.getByTestId('composer-submit')).toBeDisabled();

    const retry = () => screen.getByTestId('error-reconnect-btn');
    fireEvent.click(retry());
    await waitFor(() => expect(reconnect).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(retry()).toBeInTheDocument());
    expect(subscribe).toHaveBeenCalledTimes(1);

    online = true;
    fireEvent.click(retry());
    await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('desk-error-banner')).not.toBeInTheDocument());
    expect(screen.getByTestId('composer-textarea')).toHaveValue('断线时写的草稿');
  });
});
