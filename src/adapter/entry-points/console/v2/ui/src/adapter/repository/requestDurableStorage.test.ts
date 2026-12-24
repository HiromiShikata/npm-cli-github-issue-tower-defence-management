import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DurableStorageManager } from './requestDurableStorage';
import { requestDurableStorage } from './requestDurableStorage';

describe('requestDurableStorage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns granted when persist resolves true', async () => {
    await expect(
      requestDurableStorage({ persist: async () => true }),
    ).resolves.toEqual({ kind: 'granted' });
  });

  it('returns denied when persist resolves false', async () => {
    await expect(
      requestDurableStorage({ persist: async () => false }),
    ).resolves.toEqual({ kind: 'denied' });
  });

  it('returns unsupported when persist is absent', async () => {
    await expect(requestDurableStorage({})).resolves.toEqual({
      kind: 'unsupported',
    });
  });

  it('calls persist exactly once per call', async () => {
    const persist = vi
      .fn<NonNullable<DurableStorageManager['persist']>>()
      .mockResolvedValue(true);
    await requestDurableStorage({ persist });
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('rejects with the persist error', async () => {
    const error = new Error('persist failed');
    await expect(
      requestDurableStorage({
        persist: async () => {
          throw error;
        },
      }),
    ).rejects.toBe(error);
  });

  it('returns unsupported without an argument when navigator is unavailable', async () => {
    vi.stubGlobal('navigator', undefined);
    await expect(requestDurableStorage()).resolves.toEqual({
      kind: 'unsupported',
    });
  });
});
