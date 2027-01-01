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
    // openSession below uses a separate transcript. Only replay events from that transcript.
    const subscribe = vi.fn<typeof fixture.subscribe>(async () => () => {});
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

it('delivers each note once, including a note saved between opening and subscribing', async () => {
  const client = createFixtureClient({ emptyInitial: true });
  const { id } = await client.createSession(null);
  const start = await client.openSession(id);
  await client.setNotes(id, ['before']);
  const events = vi.fn();
  const unsubscribe = await client.subscribe(id, start.at(-1)!.id, events);
  await client.setNotes(id, ['after']);
  unsubscribe();
  const notes = (await client.openSession(id)).slice(start.length);
  expect(notes).toHaveLength(2);
  expect(events.mock.calls.map(([event]) => event.delta.entry)).toEqual(notes);
});

it('uses the configured provider list and host for onboarding and key settings', async () => {
  const client = createFixtureClient({ emptyInitial: true });
  client.listModelOptions = async () => ({
    default: { provider: 'custom', model: 'local' },
    providers: [{ id: 'custom', host: '192.0.2.1:8080', base_url: 'https://192.0.2.1:8080/v1', allow_insecure_lan_http: false, wire: 'openai_chat' }],
  });
  const status = vi.fn(async (_provider: string) => ({ configured: true }));
  client.host.keychain.status = status;
  render(<App client={client} />);
  const button = await screen.findByTestId('empty-configure-key-btn');
  await waitFor(() => expect(button).toHaveTextContent('已配 1'));
  const dialog = screen.getByTestId('settings-dialog') as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; };
  fireEvent.click(button);
  expect(await screen.findByTestId('provider-btn-custom')).toHaveAttribute('data-selected', 'true');
  expect(screen.queryAllByTestId(/^provider-btn-/)).toHaveLength(1);
  expect(screen.getByTestId('provider-base-url')).toHaveValue('https://192.0.2.1:8080/v1');
  expect(status.mock.calls.map(([provider]) => provider)).toEqual(['custom', 'custom']);
});

it('keeps key entry disabled when the provider list cannot be read', async () => {
  const client = createFixtureClient({ emptyInitial: true });
  client.listModelOptions = async () => { throw new Error('offline'); };
  const status = vi.spyOn(client.host.keychain, 'status');
  render(<App client={client} />);
  const dialog = screen.getByTestId('settings-dialog') as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; };
  fireEvent.click(await screen.findByTestId('empty-configure-key-btn'));
  expect(await screen.findByText('无法加载模型列表')).toBeInTheDocument();
  expect(screen.queryAllByTestId(/^provider-btn-/)).toHaveLength(0);
  expect(screen.getByTestId('keychain-save-btn')).toBeDisabled();
  expect(status).not.toHaveBeenCalled();
});

it('does not bind a key or update the saved endpoint after an endpoint write failure', async () => {
  const client = createFixtureClient({ emptyInitial: true });
  const save = vi.spyOn(client, 'setProviderEndpoint').mockRejectedValue(new Error('offline'));
  const key = vi.spyOn(client.host.keychain, 'set');
  render(<App client={client} />);
  const dialog = screen.getByTestId('settings-dialog') as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; };
  fireEvent.click(await screen.findByTestId('empty-configure-key-btn'));
  const magpie = await screen.findByTestId('provider-btn-local-magpie');
  fireEvent.click(magpie);
  const input = screen.getByTestId('provider-base-url');
  fireEvent.change(input, { target: { value: 'http://[fc00::]:8000/v1' } });
  const toggle = screen.getByRole('checkbox', { name: '允许局域网明文 HTTP' });
  fireEvent.click(toggle);
  fireEvent.change(screen.getByTestId('keychain-apikey-input'), { target: { value: 'fixture' } });
  fireEvent.submit(input.closest('form')!);
  expect(await screen.findByText(/连接设置未保存/)).toBeVisible();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'local-magpie', host: '[fc00::]:3425' }), 'http://[fc00::]:8000/v1', true);
  expect(key).not.toHaveBeenCalled();
  fireEvent.click(magpie);
  expect(input).toHaveValue('http://[fc00::]:3425');
  expect(toggle).not.toBeChecked();
});

it('keeps a saved URL after key failure and retries only the key with the new host and port', async () => {
  const client = createFixtureClient({ emptyInitial: true });
  const save = vi.spyOn(client, 'setProviderEndpoint');
  const key = vi.spyOn(client.host.keychain, 'set').mockRejectedValueOnce(new Error('locked'));
  render(<App client={client} />);
  const dialog = screen.getByTestId('settings-dialog') as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; };
  fireEvent.click(await screen.findByTestId('empty-configure-key-btn'));
  fireEvent.click(await screen.findByTestId('provider-btn-vllm'));
  const url = screen.getByTestId('provider-base-url');
  const input = screen.getByTestId('keychain-apikey-input');
  fireEvent.change(url, { target: { value: 'https://gateway.example/v1' } });
  fireEvent.change(input, { target: { value: 'fixture' } });
  fireEvent.submit(input.closest('form')!);
  expect(await screen.findByText(/连接设置已保存，密钥写入失败/)).toBeVisible();
  expect(url).toHaveValue('https://gateway.example/v1');
  fireEvent.submit(input.closest('form')!);
  await waitFor(() => expect(input).toHaveValue(''));
  expect(save).toHaveBeenCalledTimes(1);
  expect(key).toHaveBeenCalledTimes(2);
  expect(key).toHaveBeenLastCalledWith('vllm', 'fixture', 'gateway.example:443');
});
