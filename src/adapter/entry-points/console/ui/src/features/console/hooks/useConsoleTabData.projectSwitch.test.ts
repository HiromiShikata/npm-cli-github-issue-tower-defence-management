import { renderHook, waitFor } from '@testing-library/react';
import type { ConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { useConsoleTabData } from './useConsoleTabData';

const listOf = (pjcode: string, title: string) => ({
  pjcode,
  items: [
    {
      number: 1,
      title,
      url: `https://github.com/o/${pjcode}/issues/1`,
      projectItemId: `PVTI_${pjcode}`,
      relatedOpenPullRequestUrls: [],
    },
  ],
});

describe('useConsoleTabData when the project changes', () => {
  it('shows no list of the previous project while the device copy of the new project is being read', async () => {
    let releaseBeta: () => void = () => undefined;
    const betaGate = new Promise<void>((resolve) => {
      releaseBeta = resolve;
    });
    const store = {
      readTabList: jest.fn(async (pjcode: string, tab: string) => {
        if (pjcode === 'beta') await betaGate;
        return tab === 'prs'
          ? {
              syncedAt: '2026-12-19T06:00:00.000Z',
              list: listOf(pjcode, `${pjcode} item`),
            }
          : null;
      }),
      subscribe: () => () => undefined,
    } as unknown as ConsoleOfflineStore;

    const { result, rerender } = renderHook(
      ({ pjcode }: { pjcode: string }) => useConsoleTabData(pjcode, store),
      { initialProps: { pjcode: 'acme' } },
    );
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe('acme item'),
    );

    rerender({ pjcode: 'beta' });
    expect(result.current.snapshots.prs).toBeNull();

    releaseBeta();
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe('beta item'),
    );
  });
});
