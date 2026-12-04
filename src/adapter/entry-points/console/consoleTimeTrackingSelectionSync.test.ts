/* eslint-disable @typescript-eslint/consistent-type-assertions */
import { EventEmitter } from 'events';
import * as https from 'https';
import {
  fetchExternalSelection,
  parseExternalSelectionResponse,
  safeExternalMessage,
} from './consoleTimeTrackingSelectionSync';

jest.mock('https', () => ({
  ...jest.requireActual<typeof import('https')>('https'),
  get: jest.fn(),
}));

const config = {
  endpointUrl: 'https://example.test/selection',
  apiKey: 'key with spaces+symbols',
  unchangedPjcodes: ['fixed'],
};

describe('console time tracking selection response handling', () => {
  it('accepts an ng response with an omitted selection', () => {
    expect(
      parseExternalSelectionResponse({ result: 'ng', message: 'not selected' }),
    ).toEqual({ result: 'ng', message: 'not selected', selection: null });
  });

  it('rejects an ok response with an omitted selection', () => {
    expect(parseExternalSelectionResponse({ result: 'ok' })).toBeNull();
  });
});

describe('safeExternalMessage', () => {
  it('redacts the URL-serialized API key, including plus-encoded spaces', () => {
    const serializedRequest =
      'https://example.test/selection?key=key+with+spaces%2Bsymbols&client=tdpm-console';
    const safe = safeExternalMessage(serializedRequest, config);
    expect(safe).not.toContain('key+with+spaces');
    expect(safe).not.toContain(config.apiKey);
    expect(safe).toContain('[redacted]');
  });
});

describe('fetchExternalSelection', () => {
  it('requests HTTPS and parses a successful response', async () => {
    // The Node HTTPS callback supplies an IncomingMessage; this focused mock only needs its event API and status.
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    const response = new EventEmitter() as EventEmitter & {
      statusCode?: number;
    };
    response.statusCode = 200;
    const request = Object.assign(new EventEmitter(), {
      setTimeout: jest.fn(),
      destroy: jest.fn(),
    });
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    const getMock = https.get as unknown as jest.Mock;
    getMock.mockImplementation(
      (url: string, callback: (response: unknown) => void) => {
        expect(String(url)).toBe(
          'https://example.test/selection?key=key+with+spaces%2Bsymbols&client=tdpm-console',
        );
        process.nextTick(() => {
          // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
          callback(response as never);
          response.emit(
            'data',
            JSON.stringify({ result: 'ok', selection: null }),
          );
          response.emit('end');
        });
        // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
        return request as never;
      },
    );

    await expect(fetchExternalSelection(config)).resolves.toEqual({
      kind: 'success',
      response: { result: 'ok', selection: null },
    });
  });

  it('follows an HTTPS redirect without re-appending the API key', async () => {
    const responses = [
      Object.assign(new EventEmitter(), {
        statusCode: 302,
        headers: { location: 'https://redirect.test/result' },
      }),
      Object.assign(new EventEmitter(), { statusCode: 200, headers: {} }),
    ];
    const requests = [
      Object.assign(new EventEmitter(), {
        setTimeout: jest.fn(),
        destroy: jest.fn(),
      }),
      Object.assign(new EventEmitter(), {
        setTimeout: jest.fn(),
        destroy: jest.fn(),
      }),
    ];
    const getMock = https.get as unknown as jest.Mock;
    let requestIndex = 0;
    getMock.mockImplementation(
      (url: string, callback: (response: unknown) => void) => {
        const index = requestIndex;
        expect(String(url)).toBe(
          index === 0
            ? 'https://example.test/selection?key=key+with+spaces%2Bsymbols&client=tdpm-console'
            : 'https://redirect.test/result',
        );
        const response = responses[index];
        process.nextTick(() => {
          callback(response as never);
          if (index === 1)
            response.emit(
              'data',
              JSON.stringify({ result: 'ok', selection: null }),
            );
          response.emit('end');
        });
        requestIndex += 1;
        return requests[index] as never;
      },
    );

    await expect(fetchExternalSelection(config)).resolves.toEqual({
      kind: 'success',
      response: { result: 'ok', selection: null },
    });
  });

  it('rejects a redirect to a non-HTTPS location', async () => {
    const response = Object.assign(new EventEmitter(), {
      statusCode: 302,
      headers: { location: 'http://redirect.test/result' },
    });
    const request = Object.assign(new EventEmitter(), {
      setTimeout: jest.fn(),
      destroy: jest.fn(),
    });
    const getMock = https.get as unknown as jest.Mock;
    getMock.mockImplementation(
      (_url: string, callback: (response: unknown) => void) => {
        process.nextTick(() => {
          callback(response as never);
          response.emit('end');
        });
        return request as never;
      },
    );

    await expect(fetchExternalSelection(config)).resolves.toEqual({
      kind: 'failure',
      message: 'redirect location is not HTTPS',
    });
  });

  it('rejects a redirect without a Location header', async () => {
    const response = Object.assign(new EventEmitter(), {
      statusCode: 302,
      headers: {},
    });
    const request = Object.assign(new EventEmitter(), {
      setTimeout: jest.fn(),
      destroy: jest.fn(),
    });
    const getMock = https.get as unknown as jest.Mock;
    getMock.mockImplementation(
      (_url: string, callback: (response: unknown) => void) => {
        process.nextTick(() => {
          callback(response as never);
          response.emit('end');
        });
        return request as never;
      },
    );

    await expect(fetchExternalSelection(config)).resolves.toEqual({
      kind: 'failure',
      message: 'redirect is missing Location',
    });
  });

  it('rejects after the redirect limit', async () => {
    const requests = Array.from({ length: 6 }, () =>
      Object.assign(new EventEmitter(), {
        setTimeout: jest.fn(),
        destroy: jest.fn(),
      }),
    );
    let requestIndex = 0;
    const getMock = https.get as unknown as jest.Mock;
    getMock.mockImplementation(
      (_url: string, callback: (response: unknown) => void) => {
        const response = Object.assign(new EventEmitter(), {
          statusCode: 302,
          headers: { location: `https://redirect.test/${requestIndex + 1}` },
        });
        process.nextTick(() => {
          callback(response as never);
          response.emit('end');
        });
        return requests[requestIndex++] as never;
      },
    );

    await expect(fetchExternalSelection(config)).resolves.toEqual({
      kind: 'failure',
      message: 'too many redirects',
    });
  });

  it('returns a failure for a network error', async () => {
    const request = Object.assign(new EventEmitter(), {
      setTimeout: jest.fn(),
      destroy: jest.fn(),
    });
    jest.mocked(https.get).mockImplementation(() => {
      process.nextTick(() => request.emit('error', new Error('socket failed')));
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      return request as never;
    });

    await expect(fetchExternalSelection(config)).resolves.toEqual({
      kind: 'failure',
      message: 'network error',
    });
  });
});
