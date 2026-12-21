import {
  type ConsoleDetailPage,
  type ConsoleDetailsSyncInput,
  syncConsoleProjectDetails,
} from './consoleDetailSync';

type Recorder = {
  revisions: Array<number | null>;
  writes: string[];
  deletions: string[];
  replaced: number;
  storedRevision: number | null;
};

const makeInput = (
  pages: Array<
    Partial<ConsoleDetailPage> & { mode: ConsoleDetailPage['mode'] }
  >,
  storedRevision: number | null,
): { input: ConsoleDetailsSyncInput; recorder: Recorder } => {
  const recorder: Recorder = {
    revisions: [],
    writes: [],
    deletions: [],
    replaced: 0,
    storedRevision,
  };
  let index = 0;
  const input: ConsoleDetailsSyncInput = {
    pjcode: 'acme',
    readRevision: async () => recorder.storedRevision,
    writeRevision: async (_pjcode, revision) => {
      recorder.storedRevision = revision;
    },
    replaceAll: async () => {
      recorder.replaced += 1;
    },
    writeDetails: async (_pjcode, details) => {
      recorder.writes.push(...details.map((detail) => detail.projectItemId));
    },
    deleteDetails: async (_pjcode, ids) => {
      recorder.deletions.push(...ids);
    },
    fetchPage: async (request) => {
      recorder.revisions.push(request.sinceRevision);
      const page = pages[index];
      index += 1;
      return {
        revision: 5,
        details: [],
        removedDetails: [],
        nextOffset: null,
        ...page,
      };
    },
    signal: new AbortController().signal,
  };
  return { input, recorder };
};

describe('syncConsoleProjectDetails', () => {
  it('pages through the details and stores the revision after the last page', async () => {
    const { input, recorder } = makeInput(
      [
        {
          mode: 'delta',
          revision: 7,
          details: [{ projectItemId: 'a', revision: 7, detail: {} }],
          removedDetails: ['gone'],
          nextOffset: 1,
        },
        {
          mode: 'delta',
          revision: 7,
          details: [{ projectItemId: 'b', revision: 7, detail: {} }],
          nextOffset: null,
        },
      ],
      3,
    );
    await syncConsoleProjectDetails(input);
    expect(recorder.writes).toEqual(['a', 'b']);
    expect(recorder.deletions).toEqual(['gone']);
    expect(recorder.storedRevision).toBe(7);
    expect(recorder.revisions).toEqual([3, 3]);
  });

  it('restarts from the same since when the revision moves between pages', async () => {
    const { input, recorder } = makeInput(
      [
        { mode: 'delta', revision: 7, nextOffset: 1 },
        { mode: 'delta', revision: 8, nextOffset: null },
        { mode: 'delta', revision: 8, nextOffset: null },
      ],
      3,
    );
    await syncConsoleProjectDetails(input);
    expect(recorder.revisions).toEqual([3, 3, 3]);
    expect(recorder.storedRevision).toBe(8);
  });

  it('replaces the device copy when the server asks for a reset', async () => {
    const { input, recorder } = makeInput(
      [
        { mode: 'reset', revision: 9 },
        { mode: 'full', revision: 9, nextOffset: null },
      ],
      3,
    );
    await syncConsoleProjectDetails(input);
    expect(recorder.replaced).toBe(1);
    expect(recorder.revisions).toEqual([3, null]);
    expect(recorder.storedRevision).toBe(9);
  });

  it('starts with a full pass when nothing is stored yet', async () => {
    const { input, recorder } = makeInput(
      [{ mode: 'full', revision: 2, nextOffset: null }],
      null,
    );
    await syncConsoleProjectDetails(input);
    expect(recorder.replaced).toBe(1);
    expect(recorder.revisions).toEqual([null]);
  });

  it('fails instead of storing a revision when pages never settle', async () => {
    const pages = Array.from({ length: 20 }, (_value, index) => ({
      mode: 'delta' as const,
      revision: index,
      nextOffset: 1,
    }));
    const { input, recorder } = makeInput(pages, 3);
    await expect(syncConsoleProjectDetails(input)).rejects.toThrow(
      'Console detail sync did not settle',
    );
    expect(recorder.storedRevision).toBe(3);
  });
});
