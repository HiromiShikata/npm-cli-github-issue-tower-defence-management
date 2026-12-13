import { inspect } from 'util';
import { sanitizeErrorForLogging } from './errorSanitizer';

describe('sanitizeErrorForLogging', () => {
  describe('when the value passed to the logger carries a Request with an authorization header', () => {
    const makeRequestCarryingError = (
      token: string,
    ): Error & {
      request: Request;
    } => {
      const request = new Request('https://api.github.com/graphql', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
      });
      return Object.assign(
        new Error(`Request timed out: POST https://api.github.com/graphql`),
        { name: 'TimeoutError', request },
      );
    };

    it('does not include the bearer token in the util.inspect output of the sanitized error', () => {
      const token = 'ghp_' + 'superSecretToken123';
      const error = makeRequestCarryingError(token);

      const sanitized = sanitizeErrorForLogging(error);
      const output = inspect(sanitized, { depth: null });

      expect(output).not.toContain(token);
      expect(output).not.toContain('Bearer');
      expect(output).not.toContain('authorization');
    });

    it('does not include the bearer token in the util.inspect output when the Authorization header uses mixed case', () => {
      const token = 'ghp_' + 'anotherSecret456';
      const request = new Request('https://api.github.com/graphql', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const error = Object.assign(new Error('timeout'), {
        name: 'TimeoutError',
        request,
      });

      const sanitized = sanitizeErrorForLogging(error);
      const output = inspect(sanitized, { depth: null });

      expect(output).not.toContain(token);
    });

    it('preserves the error message and name in the sanitized output', () => {
      const error = makeRequestCarryingError('token-xyz');

      const sanitized = sanitizeErrorForLogging(error);

      expect(sanitized).toBeInstanceOf(Error);
      if (!(sanitized instanceof Error)) throw new Error('Expected Error');
      expect(sanitized.message).toBe(
        'Request timed out: POST https://api.github.com/graphql',
      );
      expect(sanitized.name).toBe('TimeoutError');
    });

    it('keeps the request url and method in the sanitized output for diagnostics', () => {
      const error = makeRequestCarryingError('token-xyz');

      const sanitized = sanitizeErrorForLogging(error);
      const output = inspect(sanitized, { depth: null });

      expect(output).toContain('https://api.github.com/graphql');
      expect(output).toContain('POST');
    });
  });

  describe('when the value passed to the logger is an HTTPError with options.headers containing an authorization header', () => {
    const makeHTTPErrorLike = (
      token: string,
    ): Error & { request: Request; options: { headers: Headers } } => {
      const request = new Request('https://api.github.com/graphql', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
      });
      const options = {
        method: 'POST' as const,
        headers: new Headers({
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        }),
      };
      return Object.assign(
        new Error(
          `Request failed with status code 401: POST https://api.github.com/graphql`,
        ),
        { name: 'HTTPError', request, options },
      );
    };

    it('does not include the bearer token from options.headers in the util.inspect output', () => {
      const token = 'ghp_' + 'restApiToken789';
      const error = makeHTTPErrorLike(token);

      const sanitized = sanitizeErrorForLogging(error);
      const output = inspect(sanitized, { depth: null });

      expect(output).not.toContain(token);
      expect(output).not.toContain('Bearer');
      expect(output).not.toContain('authorization');
    });

    it('preserves non-sensitive options fields like method in the sanitized output', () => {
      const error = makeHTTPErrorLike('ghp_token');

      const sanitized = sanitizeErrorForLogging(error);
      const output = inspect(sanitized, { depth: null });

      expect(output).toContain('POST');
    });

    it('does not include the bearer token from request.headers in the util.inspect output', () => {
      const token = 'ghp_' + 'restApiToken789';
      const error = makeHTTPErrorLike(token);

      const sanitized = sanitizeErrorForLogging(error);
      const output = inspect(sanitized, { depth: null });

      expect(output).not.toContain(token);
    });
  });

  describe('when the value carries a secret-shaped message or stack and no request property', () => {
    it('does not include the secret-shaped substring in the sanitized message', () => {
      const secret = 'ghp_' + 'sanitizerRealisticToken665544CC';
      const error = new Error(`auth failed, token=${secret}`);

      const sanitized = sanitizeErrorForLogging(error);

      expect(sanitized).toBeInstanceOf(Error);
      if (!(sanitized instanceof Error)) throw new Error('Expected Error');
      expect(sanitized.message).not.toContain(secret);
      expect(sanitized.message).toContain('auth failed, token=');
    });

    it('does not include the secret-shaped substring in the sanitized stack', () => {
      const secret = 'ghp_' + 'sanitizerStackRealisticToken778899DD';
      const error = new Error('generic failure');
      error.stack = `Error: generic failure\n    at someFunction (token=${secret})`;

      const sanitized = sanitizeErrorForLogging(error);

      expect(sanitized).toBeInstanceOf(Error);
      if (!(sanitized instanceof Error)) throw new Error('Expected Error');
      expect(sanitized.stack).not.toContain(secret);
    });
  });

  describe('when the value does not carry an authorization header', () => {
    test.each`
      description                              | input
      ${'null'}                                | ${null}
      ${'a string'}                            | ${'error string'}
      ${'a number'}                            | ${404}
      ${'undefined'}                           | ${undefined}
      ${'an Error without a request property'} | ${new Error('generic network error')}
    `('returns $description unchanged', ({ input }: { input: unknown }) => {
      expect(sanitizeErrorForLogging(input)).toBe(input);
    });
  });
});

describe('sanitizeErrorForLogging credential-bearing error shapes', () => {
  const token = 'ghs_' + 'TESTSYNTHETIC0123456789abcdef';
  const cases = [
    {
      description: 'a cause containing an HTTP error',
      createError: () =>
        Object.assign(new Error('outer failure'), {
          cause: Object.assign(new Error('Request failed'), {
            name: 'HTTPError',
            request: {
              url: 'https://api.github.com/graphql',
              method: 'POST',
              headers: { authorization: `Bearer ${token}` },
            },
            options: {
              headers: { authorization: `Bearer ${token}` },
              method: 'POST',
            },
            response: {
              status: 401,
              statusText: 'Unauthorized',
              request: { headers: { authorization: `Bearer ${token}` } },
            },
          }),
        }),
    },
    {
      description: 'plain object options headers',
      createError: () =>
        Object.assign(new Error('Request failed'), {
          name: 'HTTPError',
          url: 'https://api.github.com/graphql',
          method: 'POST',
          status: 401,
          statusText: 'Unauthorized',
          options: {
            headers: { authorization: `token ${token}` },
            method: 'POST',
          },
        }),
    },
    {
      description: 'response request headers',
      createError: () =>
        Object.assign(new Error('Request failed'), {
          name: 'HTTPError',
          url: 'https://api.github.com/graphql',
          method: 'POST',
          status: 401,
          statusText: 'Unauthorized',
          response: {
            status: 401,
            statusText: 'Unauthorized',
            request: {
              url: 'https://api.github.com/graphql',
              method: 'POST',
              headers: { authorization: `Bearer ${token}` },
            },
          },
        }),
    },
    {
      description: 'an AggregateError with a nested credential',
      createError: () =>
        Object.assign(
          new AggregateError(
            [
              Object.assign(new Error('nested failure'), {
                message: `Bearer ${token}`,
              }),
            ],
            'aggregate failure',
          ),
          {
            url: 'https://api.github.com/graphql',
            method: 'POST',
            status: 401,
            statusText: 'Unauthorized',
          },
        ),
    },
    {
      description: 'message and stack secret text',
      createError: () => {
        const error = new Error(`Request failed with Bearer ${token}`);
        error.stack = `Error: Bearer ${token}`;
        return Object.assign(error, {
          url: 'https://api.github.com/graphql',
          method: 'POST',
          status: 401,
          statusText: 'Unauthorized',
        });
      },
    },
  ];

  test.each(cases)(
    'redacts $description while keeping diagnostics',
    ({ createError }) => {
      const error = createError();
      const sanitized = sanitizeErrorForLogging(error);
      const output = inspect(sanitized, { depth: null });

      expect(output).not.toContain(token);
      expect(output.toLowerCase()).not.toContain('authorization');
      expect(output).not.toContain('Bearer');
      expect(output).toContain('401');
      expect(output).toContain('Unauthorized');
      expect(output).toContain('https://api.github.com/graphql');
      expect(output).toContain('POST');
    },
  );
});
