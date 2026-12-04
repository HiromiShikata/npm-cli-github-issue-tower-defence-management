import {
  publishConsoleCreatedTaskUrl,
  subscribeConsoleCreatedTaskUrl,
} from './consoleCreatedTaskUrl';

describe('console created task URL publication', () => {
  it('publishes the URL to every current listener and stops after unsubscribe', () => {
    const firstListener = jest.fn();
    const secondListener = jest.fn();
    const unsubscribeFirst = subscribeConsoleCreatedTaskUrl(firstListener);
    subscribeConsoleCreatedTaskUrl(secondListener);

    publishConsoleCreatedTaskUrl('https://github.com/acme/portal/issues/42');
    unsubscribeFirst();
    publishConsoleCreatedTaskUrl('https://github.com/acme/portal/issues/43');

    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(firstListener).toHaveBeenCalledWith(
      'https://github.com/acme/portal/issues/42',
    );
    expect(secondListener.mock.calls).toEqual([
      ['https://github.com/acme/portal/issues/42'],
      ['https://github.com/acme/portal/issues/43'],
    ]);
  });
});
