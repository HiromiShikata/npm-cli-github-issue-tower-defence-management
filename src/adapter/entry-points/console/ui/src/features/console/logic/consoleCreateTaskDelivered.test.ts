import {
  publishConsoleCreateTaskDelivered,
  subscribeConsoleCreateTaskDelivered,
} from './consoleCreateTaskDelivered';

describe('console create task delivered publication', () => {
  it('publishes the issue URL to every current listener and stops after unsubscribe', () => {
    const firstListener = jest.fn();
    const secondListener = jest.fn();
    const unsubscribeFirst = subscribeConsoleCreateTaskDelivered(firstListener);
    const unsubscribeSecond =
      subscribeConsoleCreateTaskDelivered(secondListener);

    publishConsoleCreateTaskDelivered(
      'https://github.com/acme/portal/issues/42',
    );
    unsubscribeFirst();
    publishConsoleCreateTaskDelivered(
      'https://github.com/acme/portal/issues/43',
    );
    unsubscribeSecond();

    expect(firstListener.mock.calls).toEqual([
      ['https://github.com/acme/portal/issues/42'],
    ]);
    expect(secondListener.mock.calls).toEqual([
      ['https://github.com/acme/portal/issues/42'],
      ['https://github.com/acme/portal/issues/43'],
    ]);
  });

  it('does nothing when no listener is subscribed', () => {
    expect(() =>
      publishConsoleCreateTaskDelivered(
        'https://github.com/acme/portal/issues/44',
      ),
    ).not.toThrow();
  });

  it('does not call a listener again after it unsubscribed twice', () => {
    const listener = jest.fn();
    const unsubscribe = subscribeConsoleCreateTaskDelivered(listener);

    unsubscribe();
    unsubscribe();
    publishConsoleCreateTaskDelivered(
      'https://github.com/acme/portal/issues/45',
    );

    expect(listener).not.toHaveBeenCalled();
  });
});
