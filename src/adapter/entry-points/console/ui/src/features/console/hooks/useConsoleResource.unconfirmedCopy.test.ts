import { act, renderHook, waitFor } from '@testing-library/react';
import { ResourceCache } from '../lib/resourceCache';
import { useConsoleResource } from './useConsoleResource';

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  let reject: (cause: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

describe('useConsoleResource stored-copy confirmation', () => {
  it.each([
    {
      name: 'network replaces the copy',
      networkError: false,
      expectedError: null,
    },
    { name: 'network fails', networkError: true, expectedError: 'offline' },
  ])(
    '$name keeps the stored copy unconfirmed until the network outcome',
    async ({ networkError, expectedError }) => {
      const local = deferred<string | undefined>();
      const network = deferred<string>();
      const cache = new ResourceCache<string>(
        () => network.promise,
        () => local.promise,
      );
      const { result } = renderHook(() =>
        useConsoleResource(cache, 'item', '/item', 'fallback'),
      );

      await act(async () => {
        local.resolve('stored copy');
        await local.promise;
      });
      await waitFor(() => expect(result.current.data).toBe('stored copy'));
      expect(result.current.isUnconfirmedCopy).toBe(true);
      expect(result.current.error).toBeNull();

      await act(async () => {
        if (networkError) {
          network.reject(new Error('offline'));
        } else {
          network.resolve('network copy');
        }
      });
      if (networkError) {
        await waitFor(() => expect(result.current.error).toBe(expectedError));
      } else {
        await waitFor(() => expect(result.current.data).toBe('network copy'));
      }
      expect(result.current.isUnconfirmedCopy).toBe(networkError);
      expect(result.current.data).toBe(
        networkError ? 'stored copy' : 'network copy',
      );
    },
  );
});
