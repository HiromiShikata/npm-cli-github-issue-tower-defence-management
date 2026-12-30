import { createConsoleStatusChangeWiring } from './consoleStatusChangeWiring';
import { createConsoleStatusChangeProcessor } from './consoleStatusChangeProcessor';
import { createConsoleStatusWatch } from './consoleStatusWatch';

jest.mock('./consoleStatusChangeProcessor', () => ({
  createConsoleStatusChangeProcessor: jest.fn(() => ({ submit: jest.fn() })),
}));
jest.mock('./consoleStatusWatch', () => ({
  createConsoleStatusWatch: jest.fn(() => ({ tick: jest.fn() })),
  startConsoleStatusWatch: jest.fn(),
}));

test('shares one rewrite queue between the status processor and status watch', () => {
  createConsoleStatusChangeWiring({
    dashboardProjectNames: ['acme'],
    consoleDataOutputDir: '/tmp/console-data',
  });

  const processorDeps = jest.mocked(createConsoleStatusChangeProcessor).mock
    .calls[0]?.[0];
  const watchDeps = jest.mocked(createConsoleStatusWatch).mock.calls[0]?.[0];
  expect(processorDeps?.rewriteLists).toBe(watchDeps?.rewriteLists);
  expect(watchDeps?.hasFailedRewrite).toEqual(expect.any(Function));
});
