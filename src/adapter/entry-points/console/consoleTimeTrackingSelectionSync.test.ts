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
