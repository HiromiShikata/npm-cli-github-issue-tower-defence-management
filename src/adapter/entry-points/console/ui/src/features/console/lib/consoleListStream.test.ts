import {
  applyConsoleListStreamPatch,
  buildConsoleListStreamUrl,
  parseConsoleListStreamBlock,
  runConsoleListStream,
  splitConsoleListStreamBlocks,
} from './consoleListStream';
import {
  applyConsoleListsResponse,
  buildConsoleTabPayload,
  type ConsoleListsResponse,
  type ConsoleStoredLists,
} from './consoleListSync';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

const createWriteGate = () =>
  createConsoleRequestPriorityGate({ backgroundLimit: 1 });

const fullResponse: ConsoleListsResponse = {
  revision: 10,
  mode: 'full',
  tabs: {
    prs: {
      document: { statusOptions: [{ name: 'Todo' }] },
      order: ['a', 'b'],
      upserts: [
        { id: 'a', row: { projectItemId: 'a', title: 'A' } },
        { id: 'b', row: { projectItemId: 'b', title: 'B' } },
      ],
    },
    stories: { document: { stories: [] }, upserts: [] },
  },
  removedTabs: [],
};

const storedFrom = (response: ConsoleListsResponse): ConsoleStoredLists => {
  const result = applyConsoleListsResponse('acme', null, response);
  if (result === 'resync') throw new Error('unexpected resync');
  return result.stored;
};

const itemIdsOf = (stored: ConsoleStoredLists, tab: string): string[] => {
  const payload = buildConsoleTabPayload(stored.tabs[tab]);
  const items = payload.items as Array<{ projectItemId: string }>;
  return items.map((item) => item.projectItemId);
};

const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text));

const fakeStreamBody = (chunks: string[]) => {
  let index = 0;
  return {
    getReader: () => ({
      read: async () =>
        index < chunks.length
          ? { done: false as const, value: bytes(chunks[index++]) }
          : { done: true as const, value: undefined },
      releaseLock: () => undefined,
    }),
  };
};

const okResponse = (chunks: string[]): Response =>
  ({
    ok: true,
    status: 200,
    body: fakeStreamBody(chunks),
  }) as unknown as Response;

const statusResponse = (status: number): Response =>
  ({ ok: false, status, body: null }) as unknown as Response;

const patchFrame = (body: unknown): string =>
  `id: ${(body as { revision: number }).revision}\nevent: patch\ndata: ${JSON.stringify(body)}\n\n`;

describe('buildConsoleListStreamUrl', () => {
  it.each([
    [
      'first connection without a stored revision',
      'acme',
      null,
      '/projects/acme/lists/stream',
    ],
    [
      'reconnect after revision 7',
      'acme',
      7,
      '/projects/acme/lists/stream?since=7',
    ],
    [
      'encodes the project code',
      'a b/c',
      0,
      '/projects/a%20b%2Fc/lists/stream?since=0',
    ],
  ])('%s', (_name, pjcode, since, expected) => {
    expect(buildConsoleListStreamUrl(pjcode, since)).toBe(expected);
  });
});

describe('splitConsoleListStreamBlocks and parseConsoleListStreamBlock', () => {
  it('keeps an incomplete block in the rest buffer and treats CRLF as LF', () => {
    expect(
      splitConsoleListStreamBlocks(
        'id: 1\r\nevent: patch\r\ndata: {}\r\n\r\nid: 2\nevent',
      ),
    ).toEqual({
      blocks: ['id: 1\nevent: patch\ndata: {}'],
      rest: 'id: 2\nevent',
    });
  });

  it.each([
    [
      'a patch frame carries its JSON body',
      'id: 4\nevent: patch\ndata: {"revision":4,"mode":"delta","tabs":{},"removedTabs":[]}',
      {
        kind: 'patch',
        body: { revision: 4, mode: 'delta', tabs: {}, removedTabs: [] },
      },
    ],
    [
      'a resync frame needs no body',
      'event: resync\ndata: {"latestRevision":9,"reason":"revision_not_retained"}',
      { kind: 'resync' },
    ],
    ['a comment line is ignored', ': keep-alive', null],
    ['an unknown event is ignored', 'event: ping\ndata: {}', null],
  ])('%s', (_name, block, expected) => {
    expect(parseConsoleListStreamBlock(block)).toEqual(expected);
  });

  it('joins multi-line data before parsing it', () => {
    expect(
      parseConsoleListStreamBlock(
        'event: patch\ndata: {"revision":1,\ndata: "mode":"delta"}',
      ),
    ).toEqual({
      kind: 'patch',
      body: { revision: 1, mode: 'delta' },
    });
  });
});

describe('applyConsoleListStreamPatch', () => {
  it('removes an item from the list and lowers the count when a patch drops it', () => {
    const stored = storedFrom(fullResponse);
    const patch: ConsoleListsResponse = {
      revision: 11,
      mode: 'delta',
      tabs: { prs: { upserts: [], order: ['b'] } },
      removedTabs: [],
    };
    const outcome = applyConsoleListStreamPatch({
      pjcode: 'acme',
      stored,
      body: patch,
    });
    if (outcome.kind !== 'applied')
      throw new Error(`expected applied, got ${outcome.kind}`);
    expect(outcome.result.stored.revision).toBe(11);
    expect(itemIdsOf(outcome.result.stored, 'prs')).toEqual(['b']);
    expect(itemIdsOf(outcome.result.stored, 'prs').length).toBe(1);
  });

  it('adds an item and raises the count when a patch adds it', () => {
    const stored = storedFrom(fullResponse);
    const patch: ConsoleListsResponse = {
      revision: 12,
      mode: 'delta',
      tabs: {
        prs: {
          upserts: [{ id: 'c', row: { projectItemId: 'c', title: 'C' } }],
          order: ['a', 'b', 'c'],
        },
      },
      removedTabs: [],
    };
    const outcome = applyConsoleListStreamPatch({
      pjcode: 'acme',
      stored,
      body: patch,
    });
    if (outcome.kind !== 'applied')
      throw new Error(`expected applied, got ${outcome.kind}`);
    expect(itemIdsOf(outcome.result.stored, 'prs')).toEqual(['a', 'b', 'c']);
  });

  it.each([
    ['the same revision is already applied', 10],
    ['an older revision arrives late', 9],
  ])('ignores a frame when %s', (_name, revision) => {
    const stored = storedFrom(fullResponse);
    const body: ConsoleListsResponse = {
      revision,
      mode: 'delta',
      tabs: { prs: { upserts: [], order: [] } },
      removedTabs: [],
    };
    const outcome = applyConsoleListStreamPatch({
      pjcode: 'acme',
      stored,
      body,
    });
    expect(outcome).toEqual({
      kind: 'ignored',
      reason: revision === 10 ? 'duplicate' : 'older',
    });
  });

  it('asks for a resync when a delta cannot be applied to the stored state', () => {
    const stored = storedFrom(fullResponse);
    const body: ConsoleListsResponse = {
      revision: 13,
      mode: 'delta',
      tabs: { prs: { upserts: [], order: ['a', 'missing'] } },
      removedTabs: [],
    };
    expect(
      applyConsoleListStreamPatch({ pjcode: 'acme', stored, body }),
    ).toEqual({ kind: 'resync' });
  });

  it('applies a delta to a stored state that does not exist yet by asking for resync', () => {
    const body: ConsoleListsResponse = {
      revision: 3,
      mode: 'delta',
      tabs: {},
      removedTabs: [],
    };
    expect(
      applyConsoleListStreamPatch({ pjcode: 'acme', stored: null, body }),
    ).toEqual({ kind: 'resync' });
  });

  it('rejects a body that is not a lists response', () => {
    expect(() =>
      applyConsoleListStreamPatch({
        pjcode: 'acme',
        stored: null,
        body: { nope: true },
      }),
    ).toThrow('Invalid console list stream patch');
  });
});

describe('runConsoleListStream', () => {
  const flushAsync = async (): Promise<void> => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  };

  it('reconnects from the last applied revision, applies only later patches, and stops when aborted', async () => {
    const controller = new AbortController();
    let applied = 10;
    const requestedUrls: string[] = [];
    const received: unknown[] = [];
    const patch11 = { revision: 11, mode: 'delta', tabs: {}, removedTabs: [] };
    const patch12 = { revision: 12, mode: 'delta', tabs: {}, removedTabs: [] };
    const responses = [
      okResponse([patchFrame(patch11)]),
      okResponse([patchFrame(patch12)]),
    ];
    await runConsoleListStream({
      pjcode: 'acme',
      readSinceRevision: () => applied,
      onPatch: async (body) => {
        received.push(body);
        applied = (body as { revision: number }).revision;
        if (applied === 12) controller.abort();
      },
      onResync: async () => undefined,
      onUnsupported: () => undefined,
      fetchStream: async (url) => {
        requestedUrls.push(url);
        const next = responses.shift();
        if (next === undefined) throw new Error('no more responses');
        return next;
      },
      wait: async () => undefined,
      writeGate: createWriteGate(),
      signal: controller.signal,
    });
    expect(requestedUrls).toEqual([
      '/projects/acme/lists/stream?since=10',
      '/projects/acme/lists/stream?since=11',
    ]);
    expect(received).toEqual([patch11, patch12]);
  });

  it('calls onResync when the server sends a resync frame', async () => {
    const controller = new AbortController();
    let resyncs = 0;
    await runConsoleListStream({
      pjcode: 'acme',
      readSinceRevision: () => 3,
      onPatch: async () => undefined,
      onResync: async () => {
        resyncs += 1;
        controller.abort();
      },
      onUnsupported: () => undefined,
      fetchStream: async () =>
        okResponse([
          'event: resync\ndata: {"latestRevision":9,"reason":"revision_not_retained"}\n\n',
        ]),
      wait: async () => undefined,
      writeGate: createWriteGate(),
      signal: controller.signal,
    });
    expect(resyncs).toBe(1);
  });

  it('treats a 404 as a server without the stream: no retry and no patch handling', async () => {
    const controller = new AbortController();
    let fetches = 0;
    let unsupported = 0;
    await runConsoleListStream({
      pjcode: 'acme',
      readSinceRevision: () => null,
      onPatch: async () => undefined,
      onResync: async () => undefined,
      onUnsupported: () => {
        unsupported += 1;
      },
      fetchStream: async () => {
        fetches += 1;
        return statusResponse(404);
      },
      wait: async () => {
        throw new Error('must not wait before giving up on 404');
      },
      writeGate: createWriteGate(),
      signal: controller.signal,
    });
    expect({ fetches, unsupported }).toEqual({ fetches: 1, unsupported: 1 });
  });

  it('backs off while offline, then reconnects and applies only the deltas after the last revision', async () => {
    const controller = new AbortController();
    let applied = 20;
    const waits: number[] = [];
    const requestedUrls: string[] = [];
    const attempts: Array<() => Promise<Response>> = [
      async () => {
        throw new TypeError('Failed to fetch');
      },
      async () => {
        throw new TypeError('Failed to fetch');
      },
      async () =>
        okResponse([
          patchFrame({
            revision: 21,
            mode: 'delta',
            tabs: {},
            removedTabs: [],
          }),
        ]),
    ];
    await runConsoleListStream({
      pjcode: 'acme',
      readSinceRevision: () => applied,
      onPatch: async (body) => {
        applied = (body as { revision: number }).revision;
        controller.abort();
      },
      onResync: async () => undefined,
      onUnsupported: () => undefined,
      fetchStream: async (url) => {
        requestedUrls.push(url);
        const attempt = attempts.shift();
        if (attempt === undefined) throw new Error('no more attempts');
        return attempt();
      },
      wait: async (ms) => {
        waits.push(ms);
      },
      writeGate: createWriteGate(),
      signal: controller.signal,
    });
    expect(requestedUrls).toEqual([
      '/projects/acme/lists/stream?since=20',
      '/projects/acme/lists/stream?since=20',
      '/projects/acme/lists/stream?since=20',
    ]);
    expect(waits).toEqual([1000, 2000]);
    expect(applied).toBe(21);
  });

  it('keeps retrying within five seconds however long the network is away', async () => {
    const controller = new AbortController();
    const waits: number[] = [];
    await runConsoleListStream({
      pjcode: 'acme',
      readSinceRevision: () => 20,
      onPatch: async () => undefined,
      onResync: async () => undefined,
      onUnsupported: () => undefined,
      fetchStream: async () => {
        throw new TypeError('Failed to fetch');
      },
      wait: async (ms) => {
        waits.push(ms);
        if (waits.length === 8) controller.abort();
      },
      writeGate: createWriteGate(),
      signal: controller.signal,
    });
    expect(waits).toEqual([1000, 2000, 4000, 4000, 4000, 4000, 4000, 4000]);
  });

  it('keeps reading after a patch handler fails and reports the failure', async () => {
    const controller = new AbortController();
    const errors: unknown[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args[0]);
    };
    try {
      let calls = 0;
      await runConsoleListStream({
        pjcode: 'acme',
        readSinceRevision: () => 0,
        onPatch: async () => {
          calls += 1;
          if (calls === 1) throw new Error('boom');
          controller.abort();
        },
        onResync: async () => undefined,
        onUnsupported: () => undefined,
        fetchStream: async () =>
          okResponse([
            patchFrame({
              revision: 1,
              mode: 'delta',
              tabs: {},
              removedTabs: [],
            }),
            patchFrame({
              revision: 2,
              mode: 'delta',
              tabs: {},
              removedTabs: [],
            }),
          ]),
        wait: async () => undefined,
        writeGate: createWriteGate(),
        signal: controller.signal,
      });
      expect(calls).toBe(2);
      expect(errors.length).toBe(1);
    } finally {
      console.error = originalError;
    }
  });

  it('stops without a further request once the signal is aborted before connecting', async () => {
    const controller = new AbortController();
    controller.abort();
    let fetches = 0;
    await flushAsync();
    await runConsoleListStream({
      pjcode: 'acme',
      readSinceRevision: () => 0,
      onPatch: async () => undefined,
      onResync: async () => undefined,
      onUnsupported: () => undefined,
      fetchStream: async () => {
        fetches += 1;
        return statusResponse(500);
      },
      wait: async () => undefined,
      writeGate: createWriteGate(),
      signal: controller.signal,
    });
    expect(fetches).toBe(0);
  });

  it('waits for writes before opening and reconnects immediately from the latest revision', async () => {
    const controller = new AbortController();
    const writeGate = createWriteGate();
    let finishWrite!: () => void;
    const write = writeGate.runForegroundWrite(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
    );
    let revision = 4;
    const requestedUrls: string[] = [];
    const waits: number[] = [];
    const stream = runConsoleListStream({
      pjcode: 'acme',
      readSinceRevision: () => revision,
      onPatch: async () => undefined,
      onResync: async () => undefined,
      onUnsupported: () => undefined,
      fetchStream: async (url) => {
        requestedUrls.push(url);
        controller.abort();
        return okResponse([]);
      },
      wait: async (ms) => {
        waits.push(ms);
      },
      writeGate,
      signal: controller.signal,
    });

    await flushAsync();
    expect(requestedUrls).toEqual([]);
    revision = 7;
    finishWrite();
    await write;
    await stream;

    expect(requestedUrls).toEqual(['/projects/acme/lists/stream?since=7']);
    expect(waits).toEqual([]);
  });

  it('aborts the active fetch on write start without retrying the intentional abort', async () => {
    const controller = new AbortController();
    const writeGate = createWriteGate();
    const warnings: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    const waits: number[] = [];
    let fetchCount = 0;
    let revision = 4;
    const requestedUrls: string[] = [];
    try {
      const stream = runConsoleListStream({
        pjcode: 'acme',
        readSinceRevision: () => revision,
        onPatch: async () => undefined,
        onResync: async () => undefined,
        onUnsupported: () => undefined,
        fetchStream: async (url, signal) => {
          requestedUrls.push(url);
          fetchCount += 1;
          if (fetchCount === 1) {
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true });
            });
            throw new DOMException('The operation was aborted.', 'AbortError');
          }
          controller.abort();
          return okResponse([]);
        },
        wait: async (ms) => {
          waits.push(ms);
        },
        writeGate,
        signal: controller.signal,
      });
      await flushAsync();
      expect(fetchCount).toBe(1);
      const write = writeGate.runForegroundWrite(async () => {
        revision = 6;
      });
      await write;
      await stream;
      expect(requestedUrls).toEqual([
        '/projects/acme/lists/stream?since=4',
        '/projects/acme/lists/stream?since=6',
      ]);
      expect(waits).toEqual([]);
      expect(warnings).toEqual([]);
    } finally {
      console.warn = originalWarn;
    }
  });

  it('ends while waiting for a write when the input is aborted', async () => {
    const inputController = new AbortController();
    const writeGate = createWriteGate();
    let finishWrite!: () => void;
    const write = writeGate.runForegroundWrite(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
    );
    let fetches = 0;
    const stream = runConsoleListStream({
      pjcode: 'acme',
      readSinceRevision: () => null,
      onPatch: async () => undefined,
      onResync: async () => undefined,
      onUnsupported: () => undefined,
      fetchStream: async () => {
        fetches += 1;
        return okResponse([]);
      },
      wait: async () => undefined,
      writeGate,
      signal: inputController.signal,
    });
    await flushAsync();
    inputController.abort();
    finishWrite();
    await write;
    await stream;
    expect(fetches).toBe(0);
  });
});
