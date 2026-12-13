import { inspect } from 'util';
import { installConsoleLogSanitizer } from '../entry-points/console/consoleLogSanitizer';
import { sanitizeLogArgument } from './errorSanitizer';

class PlainClassInstance {
  constructor(readonly value: string) {}
}

describe('sanitizeLogArgument passthrough behavior', () => {
  test.each([
    { description: 'Date', value: new Date('2024-01-02T03:04:05.000Z') },
    { description: 'Map', value: new Map([['key', 'value']]) },
    { description: 'Set', value: new Set(['value']) },
    {
      description: 'class instance',
      value: new PlainClassInstance('value'),
    },
    { description: 'plain object', value: { value: 'value' } },
  ])('returns an unchanged $description reference', ({ value }) => {
    expect(sanitizeLogArgument(value)).toBe(value);
  });

  it('keeps a Date printable through the console sanitizer', () => {
    const target = {
      log: jest.fn<void, unknown[]>(),
      info: jest.fn<void, unknown[]>(),
      debug: jest.fn<void, unknown[]>(),
      warn: jest.fn<void, unknown[]>(),
      error: jest.fn<void, unknown[]>(),
    };
    const restore = installConsoleLogSanitizer(target);
    const date = new Date('2024-01-02T03:04:05.000Z');

    target.log(date);

    expect(inspect(target.log.mock.calls[0][0])).toContain(
      '2024-01-02T03:04:05.000Z',
    );
    restore();
  });

  it('keeps request diagnostics after repeated error sanitization', () => {
    const error = Object.assign(new Error('failure'), {
      request: new Request('https://api.github.com/graphql', {
        method: 'POST',
        headers: { Authorization: 'bearer test-token' },
      }),
    });

    const sanitized = sanitizeLogArgument(sanitizeLogArgument(error));

    expect(sanitized).toMatchObject({
      message: 'failure',
      request: {
        url: 'https://api.github.com/graphql',
        method: 'POST',
      },
    });
  });
});
