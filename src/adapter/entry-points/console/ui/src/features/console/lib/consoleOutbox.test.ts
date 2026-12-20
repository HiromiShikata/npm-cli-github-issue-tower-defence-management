import { createConsoleOutbox, type ConsoleOutboxAction } from './consoleOutbox';

const actions: ConsoleOutboxAction[] = [
  {
    actionId: 'first',
    createdAt: 1,
    idempotencyKey: 'same-first',
    payload: { value: 1 },
  },
  {
    actionId: 'second',
    createdAt: 2,
    idempotencyKey: 'same-second',
    payload: { value: 2 },
  },
];

describe('console outbox', () => {
  it('writes an offline action before acknowledging it and survives reopen', async () => {
    const outbox = createConsoleOutbox();
    await expect(outbox.enqueue(actions[0])).resolves.toEqual(actions[0]);
    await outbox.close();

    const reopened = createConsoleOutbox();
    await expect(reopened.list()).resolves.toEqual([actions[0]]);
    await reopened.close();
  });

  it('replays pending actions in creation order with the same idempotency keys', async () => {
    const replay = jest.fn<Promise<void>, [ConsoleOutboxAction]>(
      async () => undefined,
    );
    const outbox = createConsoleOutbox({ replay });
    await outbox.enqueue(actions[1]);
    await outbox.enqueue(actions[0]);

    await outbox.replayPending();

    expect(replay.mock.calls.map(([action]) => action.idempotencyKey)).toEqual([
      'same-first',
      'same-second',
    ]);
  });

  it('keeps a failed replay in the outbox with its error', async () => {
    const replay = jest.fn<Promise<void>, [ConsoleOutboxAction]>(async () => {
      throw new Error('server rejected');
    });
    const outbox = createConsoleOutbox({ replay });
    await outbox.enqueue(actions[0]);

    await expect(outbox.replayPending()).resolves.toEqual(
      expect.objectContaining({ failed: 1 }),
    );
    await expect(outbox.list()).resolves.toEqual([
      expect.objectContaining({ actionId: 'first', error: 'server rejected' }),
    ]);
  });

  it('keeps an action after a fresh outbox module instance is created', async () => {
    jest.resetModules();
    const firstModule =
      require('./consoleOutbox') as typeof import('./consoleOutbox');
    const first = firstModule.createConsoleOutbox();
    await first.enqueue(actions[0]);
    await first.close();

    jest.resetModules();
    const secondModule =
      require('./consoleOutbox') as typeof import('./consoleOutbox');
    const second = secondModule.createConsoleOutbox();
    await expect(second.list()).resolves.toEqual([actions[0]]);
    await second.close();
  });
});
