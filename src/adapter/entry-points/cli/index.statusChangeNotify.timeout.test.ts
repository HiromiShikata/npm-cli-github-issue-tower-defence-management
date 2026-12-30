import { createConsoleStatusChangeNotifier } from '../../repositories/HttpConsoleStatusChangeNotifier';

describe('startDaemon and notifyFinishedIssuePreparation status-change notification', () => {
  it('never exposes the access token in a failure log', async () => {
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const notifier = createConsoleStatusChangeNotifier(
        {
          inTmuxConsoleBaseUrl: 'http://127.0.0.1:1',
          inTmuxConsoleToken: 'secret-token',
        },
        { fetchFunction: async () => new Response(null, { status: 500 }) },
      );
      await notifier.notifyStatusChanged(
        'https://github.com/example/repo/issues/1',
      );
      expect(errorSpy.mock.calls.flat().join(' ')).not.toContain(
        'secret-token',
      );
    } finally {
      errorSpy.mockRestore();
    }
  });
});
