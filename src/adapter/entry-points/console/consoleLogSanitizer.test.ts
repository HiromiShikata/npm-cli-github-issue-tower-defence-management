import { inspect } from 'util';

const { installConsoleLogSanitizer } = jest.requireActual<{
  installConsoleLogSanitizer: (
    target?: Pick<Console, 'log' | 'info' | 'debug' | 'warn' | 'error'>,
  ) => () => void;
}>('./consoleLogSanitizer');

describe('installConsoleLogSanitizer', () => {
  const token = 'gho_' + 'TESTSYNTHETIC0123456789abcdef';
  type FakeConsole = Pick<Console, 'log' | 'info' | 'debug' | 'warn' | 'error'>;
  const makeFakeConsole = (): Record<
    keyof FakeConsole,
    jest.Mock<void, unknown[]>
  > => ({
    log: jest.fn<void, unknown[]>(),
    info: jest.fn<void, unknown[]>(),
    debug: jest.fn<void, unknown[]>(),
    warn: jest.fn<void, unknown[]>(),
    error: jest.fn<void, unknown[]>(),
  });
  const makeError = () =>
    Object.assign(new Error('GitHub request failed'), {
      name: 'HTTPError',
      request: {
        url: 'https://api.github.com/graphql',
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      },
      options: { headers: { authorization: `Bearer ${token}` } },
    });

  it('sanitizes raw errors forwarded by error, warn and log', () => {
    const target = makeFakeConsole();
    const restore = installConsoleLogSanitizer(target);

    target.error(makeError());
    target.warn(makeError());
    target.log(makeError());

    for (const call of [
      ...target.error.mock.calls,
      ...target.warn.mock.calls,
      ...target.log.mock.calls,
    ]) {
      const output = inspect(call, { depth: null });
      expect(output).not.toContain(token);
      expect(output.toLowerCase()).not.toContain('authorization');
      expect(output).toContain('GitHub request failed');
      expect(output).toContain('https://api.github.com/graphql');
    }
    restore();
  });

  it('redacts secret strings and leaves ordinary strings and numbers unchanged', () => {
    const target = makeFakeConsole();
    const restore = installConsoleLogSanitizer(target);

    target.log(`Bearer ${token}`);
    target.log('ordinary text', 42);

    expect(target.log.mock.calls[0][0]).not.toContain(token);
    expect(target.log.mock.calls[1]).toEqual(['ordinary text', 42]);
    restore();
  });

  it('restores original methods and forwards this and every argument', () => {
    const target = makeFakeConsole();
    const originalLog = target.log;
    const restore = installConsoleLogSanitizer(target);
    const args = ['message', 42, { value: true }];

    target.log(...args);
    expect(target.log.mock.calls[0]).toHaveLength(3);
    expect(target.log.mock.instances[0]).toBe(target);
    restore();
    expect(target.log).toBe(originalLog);
    target.log(...args);
    expect(target.log).toHaveBeenLastCalledWith(...args);
  });
});
