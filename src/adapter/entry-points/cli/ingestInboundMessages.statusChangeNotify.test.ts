import { createConsoleStatusChangeNotifier } from '../../repositories/HttpConsoleStatusChangeNotifier';

describe('ingestInboundMessages status-change notification', () => {
  it('does not send when the console URL is absent', async () => {
    const fetchFunction = jest.fn();
    const notifier = createConsoleStatusChangeNotifier(
      { consoleAccessToken: 'token' },
      { fetchFunction },
    );
    await notifier.notifyStatusChanged(
      'https://github.com/example/repo/issues/1',
    );
    expect(fetchFunction).not.toHaveBeenCalled();
  });
});
