import { createConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { CONSOLE_TABS } from '../logic/types';
import { fetchConsoleProjectCreateOptions } from './useConsoleTabData';

const storyEntry = {
  storyName: 'regular / ops',
  storyOptionId: 'opt-ops',
  color: 'BLUE',
  description: '',
  openItemCount: 2,
  storyViewUrl: null,
  items: [],
};

const agentOption = { id: 'agent-dev', name: 'developer', color: 'GREEN' };

const storeStoriesList = async (
  pjcode: string,
  stories: Record<string, unknown>,
): Promise<void> => {
  await createConsoleOfflineStore(indexedDB).replaceSync({
    schemaVersion: 1,
    pjcode,
    syncedAt: '2026-12-19T00:00:00.000Z',
    revision: 1,
    sinceRevision: null,
    detailProjectItemIds: [],
    lists: Object.fromEntries(
      CONSOLE_TABS.map((tab) => [
        tab.name,
        tab.name === 'stories' ? stories : { items: [] },
      ]),
    ),
    details: [],
    completeness: { itemCount: 0, commentsCompleteCount: 0 },
  });
};

describe('fetchConsoleProjectCreateOptions', () => {
  it('maps the stored payload to pjcode, nameWithOwner, story entries and agent options', async () => {
    await storeStoriesList('createoptionsfull', {
      items: [],
      defaultNameWithOwner: 'owner/beta-repo',
      stories: [storyEntry],
      agentOptions: [agentOption],
    });

    const snapshot =
      await fetchConsoleProjectCreateOptions('createoptionsfull');

    expect(snapshot.pjcode).toBe('createoptionsfull');
    expect(snapshot.nameWithOwner).toBe('owner/beta-repo');
    expect(snapshot.storyEntries).toHaveLength(1);
    expect(snapshot.storyEntries[0]).toMatchObject({
      storyName: 'regular / ops',
      storyOptionId: 'opt-ops',
    });
    expect(snapshot.agentOptions).toEqual([agentOption]);
  });

  it('returns null nameWithOwner and empty options when the stored payload omits them', async () => {
    await storeStoriesList('createoptionsempty', { items: [] });

    const snapshot =
      await fetchConsoleProjectCreateOptions('createoptionsempty');

    expect(snapshot).toEqual({
      pjcode: 'createoptionsempty',
      nameWithOwner: null,
      storyEntries: [],
      agentOptions: [],
    });
  });
});
