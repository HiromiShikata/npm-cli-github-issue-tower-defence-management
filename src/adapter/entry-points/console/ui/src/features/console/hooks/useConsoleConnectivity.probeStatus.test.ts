import { act, renderHook } from '@testing-library/react';
import {
  CONSOLE_CONNECTIVITY_PROBE_PATH,
  probeConsoleOnline,
  useConsoleConnectivity,
} from './useConsoleConnectivity';

type ProbeCase = {
  name: string;
  probe: { status: number } | { networkError: TypeError };
  expectedOnline: boolean;
};

const probeCases: ReadonlyArray<ProbeCase> = [
  { name: 'HTTP 200', probe: { status: 200 }, expectedOnline: true },
  { name: 'HTTP 401', probe: { status: 401 }, expectedOnline: true },
  { name: 'HTTP 500', probe: { status: 500 }, expectedOnline: true },
  {
    name: 'network error (fetch TypeError)',
    probe: { networkError: new TypeError('Failed to fetch') },
    expectedOnline: false,
  },
];

const installProbeResponse = (probe: ProbeCase['probe']): void => {
  global.fetch = jest.fn((url: string) => {
    if (url !== CONSOLE_CONNECTIVITY_PROBE_PATH) {
      return Promise.reject(new Error(`unexpected request to ${url}`));
    }
    if ('networkError' in probe) {
      return Promise.reject(probe.networkError);
    }
    return Promise.resolve({
      ok: probe.status >= 200 && probe.status < 300,
      status: probe.status,
      json: async () => ({}),
    });
  }) as unknown as typeof fetch;
};

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve();
    }
  });
};

describe('console connectivity probe outcome', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('marks the console offline only when the probe gets no HTTP response, for every probe case', async () => {
    const outcomes: Array<{
      name: string;
      probeResolves: boolean;
      consoleOnline: boolean;
    }> = [];

    for (const probeCase of probeCases) {
      installProbeResponse(probeCase.probe);
      const { result, unmount } = renderHook(() =>
        useConsoleConnectivity({
          onOnline: () => undefined,
        }),
      );
      await settle();

      act(() => {
        result.current.checkNow();
      });
      await settle();

      const probeResolves = await probeConsoleOnline().then(
        () => true,
        () => false,
      );
      outcomes.push({
        name: probeCase.name,
        probeResolves,
        consoleOnline: result.current.isOnline,
      });
      unmount();
    }

    expect(outcomes).toEqual(
      probeCases.map((probeCase) => ({
        name: probeCase.name,
        probeResolves: probeCase.expectedOnline,
        consoleOnline: probeCase.expectedOnline,
      })),
    );
  });
});
