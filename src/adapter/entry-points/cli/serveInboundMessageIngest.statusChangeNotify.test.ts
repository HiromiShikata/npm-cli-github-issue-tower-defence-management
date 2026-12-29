import { createConsoleStatusChangeNotifier } from '../../repositories/HttpConsoleStatusChangeNotifier';

describe('serveInboundMessageIngest status-change notification', () => {
  it('waits for a notification to time out without failing the caller', async () => {
    const startedAt = Date.now();
    const notifier = createConsoleStatusChangeNotifier(
      {
        inTmuxConsoleBaseUrl: 'http://127.0.0.1:1',
        consoleAccessToken: 'token',
      },
      {
        timeoutMilliseconds: 20,
        fetchFunction: () => new Promise<Response>(() => undefined),
      },
    );
    await expect(
      notifier.notifyStatusChanged('https://github.com/example/repo/issues/1'),
    ).resolves.toBeUndefined();
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(20);
  });
});
