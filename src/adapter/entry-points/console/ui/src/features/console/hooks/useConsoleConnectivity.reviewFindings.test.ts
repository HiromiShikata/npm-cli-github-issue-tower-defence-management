import { act, renderHook } from '@testing-library/react';
import { useConsoleConnectivity } from './useConsoleConnectivity';

describe('useConsoleConnectivity concurrent resume checks', () => {
  it('does not let an older failed probe overwrite a later successful probe', async () => {
    const probes: Array<{
      resolve: () => void;
      reject: (error: Error) => void;
    }> = [];
    const probeOnline = jest.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          probes.push({ resolve, reject });
        }),
    );
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline: jest.fn() }),
    );
    act(() => result.current.reportOffline());
    act(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      probes[1]?.resolve();
      await Promise.resolve();
      probes[0]?.reject(new Error('stale failure'));
      await Promise.resolve();
    });
    expect(result.current.isOnline).toBe(true);
  });
});
