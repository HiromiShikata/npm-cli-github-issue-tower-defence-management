import {
  ConsoleRateLimitedError,
  ConsoleServerError,
  ConsoleUpstreamUnavailableError,
  createConsoleApiClient,
  isConsoleServerSideFailure,
} from './consoleApi';

type FailureCase = {
  status: number;
  expected: new (...args: never[]) => Error;
  isServerSideFailure: boolean;
};

const cases: FailureCase[] = [
  { status: 500, expected: ConsoleServerError, isServerSideFailure: true },
  { status: 501, expected: ConsoleServerError, isServerSideFailure: true },
  {
    status: 502,
    expected: ConsoleUpstreamUnavailableError,
    isServerSideFailure: true,
  },
  {
    status: 503,
    expected: ConsoleUpstreamUnavailableError,
    isServerSideFailure: true,
  },
  {
    status: 504,
    expected: ConsoleUpstreamUnavailableError,
    isServerSideFailure: true,
  },
  { status: 429, expected: ConsoleRateLimitedError, isServerSideFailure: true },
  { status: 404, expected: Error, isServerSideFailure: false },
  { status: 400, expected: Error, isServerSideFailure: false },
  { status: 401, expected: Error, isServerSideFailure: false },
  { status: 403, expected: Error, isServerSideFailure: false },
];

describe('createConsoleApiClient failed item detail read', () => {
  it.each(cases)(
    'classifies HTTP $status by its status',
    async ({ status, expected, isServerSideFailure }) => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status,
        json: async () => {
          throw new SyntaxError('not json');
        },
      })) as unknown as typeof fetch;
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      const rejection = await createConsoleApiClient()
        .fetchComments('https://github.com/o/r/issues/1')
        .catch((cause: unknown) => cause);

      expect(rejection).toBeInstanceOf(expected);
      expect(rejection instanceof ConsoleServerError).toBe(
        status === 500 || status === 501,
      );
      expect(rejection instanceof ConsoleRateLimitedError).toBe(status === 429);
      expect(isConsoleServerSideFailure(rejection)).toBe(isServerSideFailure);
      expect((rejection as Error).message).toBe(`HTTP ${status}`);
    },
  );
});
