import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { createFixtureClient } from '../core/fixture-client';

describe('Lost daemon', () => {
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
    render(<App clientOverride={client} />);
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
