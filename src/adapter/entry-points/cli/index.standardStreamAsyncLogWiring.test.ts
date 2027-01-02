import { installStandardStreamAsyncLog } from './standardStreamAsyncLog';
import { runCliProgram } from './index';

jest.mock('./standardStreamAsyncLog', () => ({
  installStandardStreamAsyncLog: jest.fn(),
}));

const mockInstallStandardStreamAsyncLog = jest.mocked(
  installStandardStreamAsyncLog,
);

const EXIT_SENTINEL = 'process.exit intercepted by the wiring test';

const runWithExitIntercepted = async (argv: string[]): Promise<void> => {
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error(EXIT_SENTINEL);
  });
  try {
    await runCliProgram(argv, () => undefined);
  } catch (error: unknown) {
    if (!(error instanceof Error && error.message === EXIT_SENTINEL)) {
      throw error;
    }
  } finally {
    exitSpy.mockRestore();
  }
};

describe('standard stream async log is installed only by serveWeb', () => {
  beforeEach(() => {
    mockInstallStandardStreamAsyncLog.mockClear();
  });

  it('is not installed by a command other than serveWeb', async () => {
    await runWithExitIntercepted(['node', 'tdpm', '--help']);

    expect(mockInstallStandardStreamAsyncLog).not.toHaveBeenCalled();
  });

  it('is installed once when serveWeb starts', async () => {
    await runWithExitIntercepted([
      'node',
      'tdpm',
      'serveWeb',
      '--configFilePath',
      '/nonexistent/standard-stream-async-log-wiring.yml',
    ]);

    expect(mockInstallStandardStreamAsyncLog).toHaveBeenCalledTimes(1);
  });
});
