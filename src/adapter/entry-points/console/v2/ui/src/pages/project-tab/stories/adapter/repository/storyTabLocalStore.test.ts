import { describe, expect, it, vi } from 'vitest';
import { createReusableStoryTabLocalStore } from './storyTabLocalStore';

describe('createReusableStoryTabLocalStore', () => {
  it('opens the local store once, shares it, and never closes it', async () => {
    const close = vi.fn();
    const open = vi.fn(async () => ({ repositories: {} as never, close }));
    const getStore = createReusableStoryTabLocalStore(open);
    const first = await getStore();
    const second = await getStore();
    expect(open).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(close).not.toHaveBeenCalled();
  });
  it('opens again after an open failure so a later operation can succeed', async () => {
    const close = vi.fn();
    const open = vi
      .fn()
      .mockRejectedValueOnce(new Error('open failed'))
      .mockResolvedValueOnce({ repositories: {} as never, close });
    const getStore = createReusableStoryTabLocalStore(open);
    await expect(getStore()).rejects.toThrow('open failed');
    await expect(getStore()).resolves.toMatchObject({ close });
    expect(open).toHaveBeenCalledTimes(2);
  });
});
