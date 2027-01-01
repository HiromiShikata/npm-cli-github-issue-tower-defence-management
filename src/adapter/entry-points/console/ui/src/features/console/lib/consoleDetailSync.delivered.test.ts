import {
  type ConsoleDetailsSyncInput,
  syncConsoleProjectDetails,
  takeConsoleDetailDelivered,
} from './consoleDetailSync';

const createInput = (
  projectItemIds: string[],
): ConsoleDetailsSyncInput => ({
  pjcode: 'acme',
  readRevision: async () => 1,
  writeRevision: async () => undefined,
  replaceAll: async () => undefined,
  writeDetails: async () => undefined,
  deleteDetails: async () => undefined,
  fetchPage: async () => ({
    revision: 2,
    mode: 'delta',
    details: projectItemIds.map((projectItemId) => ({
      projectItemId,
      revision: 2,
      detail: {},
    })),
    removedDetails: [],
    nextOffset: null,
  }),
  signal: new AbortController().signal,
});

describe('syncConsoleProjectDetails delivered details', () => {
  it('reports each delivered project item once to the prefetch', async () => {
    await syncConsoleProjectDetails(createInput(['PVTI_1', 'PVTI_2']));

    expect(takeConsoleDetailDelivered('PVTI_1')).toBe(true);
    expect(takeConsoleDetailDelivered('PVTI_1')).toBe(false);
    expect(takeConsoleDetailDelivered('PVTI_2')).toBe(true);
  });
});
