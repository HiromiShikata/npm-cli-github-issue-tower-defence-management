import { createConsoleStatusChangeNotifier } from '../../repositories/HttpConsoleStatusChangeNotifier';

describe('wakeInboundRecordedIssues status-change notification', () => {
  it('reports every status write independently', async () => {
    const calls: string[] = [];
    const notifier = createConsoleStatusChangeNotifier(
      {
        inTmuxConsoleBaseUrl: 'http://127.0.0.1:1',
        consoleAccessToken: 'token',
      },
      {
        fetchFunction: async (_url, init) => {
          calls.push(String(init.body));
          return new Response(null, { status: 204 });
        },
      },
    );
    await Promise.all([
      notifier.notifyStatusChanged('https://github.com/example/repo/issues/1'),
      notifier.notifyStatusChanged('https://github.com/example/repo/issues/2'),
    ]);
    expect(calls).toEqual([
      '{"urls":["https://github.com/example/repo/issues/1"]}',
      '{"urls":["https://github.com/example/repo/issues/2"]}',
    ]);
  });
});
