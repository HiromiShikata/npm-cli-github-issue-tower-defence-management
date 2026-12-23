import type { Issue } from '../../../../../../../../domain/entities/Issue';
import { GenerateConsoleListsUseCase } from '../../../../../../../../domain/usecases/console/GenerateConsoleListsUseCase';
import {
  type ConsoleApiClient,
  ConsoleNetworkError,
  ConsoleUpstreamUnavailableError,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
  itemDetailTargetsFromListPayload,
  listItemChangeSignature,
} from './consoleItemDetailPrefetch';
import { serverErrorRetryDelayMs } from './consoleServerErrorRetry';

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const createSignatureStore = (
  initial: Record<string, string> = {},
): ItemDetailSignatureStore & { readonly data: Record<string, string> } => {
  const holder = { data: { ...initial } };
  return {
    get data() {
      return holder.data;
    },
    load: () => ({ ...holder.data }),
    save: (signatures) => {
      holder.data = { ...signatures };
    },
  };
};

type Calls = { method: string; url: string }[];

const createClient = (
  options: {
    failWith?: (method: string, url: string) => unknown;
    gate?: () => Promise<void>;
  } = {},
): { client: ConsoleApiClient; calls: Calls; maxInFlight: () => number } => {
  const calls: Calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const call = async (method: string, url: string): Promise<void> => {
    calls.push({ method, url });
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (options.gate !== undefined) await options.gate();
      await tick();
      const failure = options.failWith?.(method, url);
      if (failure !== undefined) throw failure;
    } finally {
      inFlight -= 1;
    }
  };
  const client: ConsoleApiClient = {
    fetchItemBody: async (url) => {
      await call('fetchItemBody', url);
      return '';
    },
    fetchCrossReferences: async () => [],
    fetchComments: async (url) => {
      await call('fetchComments', url);
      return [];
    },
    fetchPrFiles: async (url) => {
      await call('fetchPrFiles', url);
      return [];
    },
    fetchPrCommits: async (url) => {
      await call('fetchPrCommits', url);
      return [];
    },
    fetchRelatedPrs: async (url) => {
      await call('fetchRelatedPrs', url);
      return [];
    },
    fetchIssueState: async (url) => {
      await call('fetchIssueState', url);
      return {} as never;
    },
    fetchPullRequestStatus: async (url) => {
      await call('fetchPullRequestStatus', url);
      return {} as never;
    },
  };
  return { client, calls, maxInFlight: () => maxInFlight };
};

const target = (
  url: string,
  isPr = false,
  signature = `sig-${url}`,
): ItemDetailPrefetchTarget => ({
  url,
  isPr,
  loadsRelatedPullRequests: false,
  signature,
});

const flushAll = async (): Promise<void> => {
  for (let index = 0; index < 50; index += 1) {
    await tick();
  }
};

const runPendingTimersUntil = async (condition: () => boolean): Promise<void> => {
  for (let index = 0; index < 50 && !condition(); index += 1) {
    await jest.runOnlyPendingTimersAsync();
  }
};

describe('itemDetailTargetsFromListPayload and hashListItemSignature', () => {
  it('changes the signature when a field the list shows changes, and keeps it when nothing changed', () => {
    const base = {
      number: 1,
      title: 'a',
      status: 'Todo',
      url: 'u',
      isPr: false,
    };
    const cases: ReadonlyArray<
      readonly [string, Record<string, unknown>, boolean]
    > = [
      ['same fields', { ...base }, true],
      ['status changed', { ...base, status: 'Done' }, false],
      ['title changed', { ...base, title: 'b' }, false],
      ['label added', { ...base, labels: ['x'] }, false],
    ];
    for (const [name, item, same] of cases) {
      expect({
        name,
        same: listItemChangeSignature(item) === listItemChangeSignature(base),
      }).toEqual({ name, same });
    }
  });

  it('changes the signature when a comment-only signal changes without updatedAt', () => {
    const base = {
      number: 1,
      title: 'a',
      status: 'Todo',
      url: 'u',
      isPr: false,
      commentCount: 1,
      lastCommentId: 10,
      lastCommentUpdatedAt: '2026-12-05T00:00:00Z',
    };
    expect(listItemChangeSignature({ ...base, commentCount: 2 })).not.toBe(
      listItemChangeSignature(base),
    );
    expect(listItemChangeSignature({ ...base, lastCommentId: 11 })).not.toBe(
      listItemChangeSignature(base),
    );
    expect(
      listItemChangeSignature({
        ...base,
        lastCommentUpdatedAt: '2026-12-05T00:01:00Z',
      }),
    ).not.toBe(listItemChangeSignature(base));
  });

  it('reads items with a url from the list payload and ignores the rest', () => {
    const targets = itemDetailTargetsFromListPayload({
      items: [
        { url: 'https://github.com/o/r/pull/1', isPr: true, number: 1 },
        { number: 2 },
        'x',
      ],
    });
    expect(targets.map((item) => [item.url, item.isPr])).toEqual([
      ['https://github.com/o/r/pull/1', true],
    ]);
    expect(itemDetailTargetsFromListPayload(null)).toEqual([]);
  });

  it('changes the target signature when the real list producer output reflects a body change', () => {
    const usecase = new GenerateConsoleListsUseCase();
    const baseIssue: Issue = {
      nameWithOwner: 'demo/repo',
      number: 1,
      title: 'Issue',
      state: 'OPEN',
      status: 'Todo by human',
      story: null,
      nextActionDate: null,
      nextActionHour: null,
      estimationMinutes: null,
      dependedIssueUrls: [],
      completionDate50PercentConfidence: null,
      url: 'https://github.com/demo/repo/issues/1',
      assignees: ['owner-login'],
      labels: [],
      org: 'demo',
      repo: 'repo',
      body: 'first body',
      itemId: 'item-1',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date('2026-06-13T08:18:45.000Z'),
      author: 'someone',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
    };
    const project = {
      status: { statuses: [] },
      story: null,
      agent: null,
    };
    const createPayload = (body: string) =>
      usecase.run({
        project: project as never,
        issues: [{ ...baseIssue, body }],
        pjcode: 'demo',
        assigneeLogin: 'owner-login',
        generatedAt: '2026-06-14T07:22:33Z',
        workflowBlockerStoryName: null,
        urlOfStoryView: null,
        now: new Date('2026-06-14T10:00:00Z'),
      })['todo-by-human'];
    const first = createPayload('first body');
    const second = createPayload('updated body');

    const firstTarget = itemDetailTargetsFromListPayload(first)[0];
    const secondTarget = itemDetailTargetsFromListPayload(second)[0];
    expect(firstTarget).toBeDefined();
    expect(secondTarget).toBeDefined();
    expect(secondTarget?.signature).not.toBe(firstTarget?.signature);
  });
});

describe('createItemDetailPrefetcher', () => {
  it('passes fetched body and comment markdown to the image prefetch callback before issue state', async () => {
    const { client, calls } = createClient();
    client.fetchItemBody = async (url) => {
      calls.push({ method: 'fetchItemBody', url });
      return 'body markdown';
    };
    client.fetchComments = async (url) => {
      calls.push({ method: 'fetchComments', url });
      return [{ body: 'comment markdown' }] as never;
    };
    const onMarkdownFetched = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      onMarkdownFetched,
    } as never);

    await prefetcher.enqueue([target('u-markdown')]);
    await flushAll();

    expect(onMarkdownFetched).toHaveBeenCalledWith('u-markdown', [
      'body markdown',
      'comment markdown',
    ]);
    expect(calls.map((call) => call.method)).toEqual([
      'fetchItemBody',
      'fetchComments',
      'fetchIssueState',
    ]);
  });

  it('warns and continues when the markdown callback throws', async () => {
    const { client } = createClient();
    client.fetchItemBody = async () => 'body';
    client.fetchComments = async () => [];
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      onMarkdownFetched: () => {
        throw new Error('callback failed');
      },
    } as never);

    await prefetcher.enqueue([target('u-callback-error')]);
    await flushAll();

    expect(warning).toHaveBeenCalled();
    expect(prefetcher.pendingCount()).toBe(0);
    warning.mockRestore();
  });

  it('fetches only items whose detail is missing or whose signature changed', async () => {
    const { client, calls } = createClient();
    const store = createSignatureStore({ 'u-same': 'sig-same' });
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([
      target('u-same', false, 'sig-same'),
      target('u-new', false),
    ]);
    await flushAll();

    expect(new Set(calls.map((call) => call.url))).toEqual(new Set(['u-new']));
  });

  it('reads markdown from a stored detail when its fetch is skipped', async () => {
    const { client, calls } = createClient();
    const store = createSignatureStore({ 'u-same': 'sig-same' });
    const readLocalMarkdownSources = jest
      .fn()
      .mockResolvedValue(['stored body', 'stored comment']);
    const onMarkdownFetched = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
      readLocalMarkdownSources,
      onMarkdownFetched,
    } as never);

    await prefetcher.enqueue([target('u-same', false, 'sig-same')]);

    expect(calls).toEqual([]);
    expect(readLocalMarkdownSources).toHaveBeenCalledWith(
      target('u-same', false, 'sig-same'),
    );
    expect(onMarkdownFetched).toHaveBeenCalledWith('u-same', [
      'stored body',
      'stored comment',
    ]);
  });

  it('warns and continues when reading stored markdown rejects', async () => {
    const { client } = createClient();
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const onMarkdownFetched = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore({
        'u-rejected': 'sig-rejected',
        'u-next': 'sig-next',
      }),
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      readLocalMarkdownSources: (item: ItemDetailPrefetchTarget) =>
        item.url === 'u-rejected'
          ? Promise.reject(new Error('reader failed'))
          : Promise.resolve(['next body']),
      onMarkdownFetched,
    } as never);

    await prefetcher.enqueue([
      target('u-rejected', false, 'sig-rejected'),
      target('u-next', false, 'sig-next'),
    ]);

    expect(warning).toHaveBeenCalled();
    expect(onMarkdownFetched).toHaveBeenCalledWith('u-next', ['next body']);
    warning.mockRestore();
  });

  it('does not invoke the markdown callback for a null stored result', async () => {
    const onMarkdownFetched = jest.fn();
    const readLocalMarkdownSources = jest.fn().mockResolvedValue(null);
    const prefetcher = createItemDetailPrefetcher({
      client: createClient().client,
      signatureStore: createSignatureStore({ 'u-null': 'sig-null' }),
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      readLocalMarkdownSources,
      onMarkdownFetched,
    } as never);

    await prefetcher.enqueue([target('u-null', false, 'sig-null')]);

    expect(readLocalMarkdownSources).toHaveBeenCalledTimes(1);
    expect(onMarkdownFetched).not.toHaveBeenCalled();
  });

  it('warns and continues when the stored markdown callback throws', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const prefetcher = createItemDetailPrefetcher({
      client: createClient().client,
      signatureStore: createSignatureStore({ 'u-callback': 'sig-callback' }),
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      readLocalMarkdownSources: async () => ['stored body'],
      onMarkdownFetched: () => {
        throw new Error('stored callback failed');
      },
    } as never);

    await prefetcher.enqueue([target('u-callback', false, 'sig-callback')]);

    expect(warning).toHaveBeenCalled();
    expect(prefetcher.pendingCount()).toBe(0);
    warning.mockRestore();
  });

  it('fetches the pull request-only endpoints for a pull request and only the issue endpoints for an issue', async () => {
    const { client, calls } = createClient();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => true,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([target('pr', true), target('issue', false)]);
    await flushAll();

    const methodsFor = (url: string) =>
      calls.filter((call) => call.url === url).map((call) => call.method);
    expect({
      issue: methodsFor('issue'),
      pr: methodsFor('pr'),
    }).toEqual({
      issue: ['fetchItemBody', 'fetchComments', 'fetchIssueState'],
      pr: [
        'fetchItemBody',
        'fetchComments',
        'fetchIssueState',
        'fetchPrFiles',
        'fetchPrCommits',
        'fetchPullRequestStatus',
      ],
    });
  });

  it('fetches the related pull requests of an issue that lists open pull requests, with the files and commits of each', async () => {
    const { client, calls } = createClient();
    client.fetchRelatedPrs = async (url) => {
      calls.push({ method: 'fetchRelatedPrs', url });
      return [
        { url: 'https://github.com/o/r/pull/9' },
        { url: 'https://github.com/o/r/pull/10' },
      ] as never;
    };
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => false,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });
    const targets = itemDetailTargetsFromListPayload({
      items: [
        {
          url: 'https://github.com/o/r/issues/2',
          isPr: false,
          relatedOpenPullRequestUrls: ['https://github.com/o/r/pull/9'],
        },
        { url: 'https://github.com/o/r/issues/3', isPr: false },
      ],
    });

    await prefetcher.enqueue(targets);
    await flushAll();

    const methodsFor = (url: string) =>
      calls.filter((call) => call.url === url).map((call) => call.method);
    expect({
      issueWithRelated: methodsFor('https://github.com/o/r/issues/2'),
      issueWithout: methodsFor('https://github.com/o/r/issues/3'),
      relatedPr9: methodsFor('https://github.com/o/r/pull/9'),
      relatedPr10: methodsFor('https://github.com/o/r/pull/10'),
    }).toEqual({
      issueWithRelated: [
        'fetchItemBody',
        'fetchComments',
        'fetchIssueState',
        'fetchRelatedPrs',
      ],
      issueWithout: ['fetchItemBody', 'fetchComments', 'fetchIssueState'],
      relatedPr9: ['fetchPrFiles', 'fetchPrCommits'],
      relatedPr10: ['fetchPrFiles', 'fetchPrCommits'],
    });
  });

  it.each([
    ['is still waiting in the queue', 1],
    ['is already being fetched', 4],
  ])(
    'fetches the related pull requests of an item listed again by a tab that needs them while the first fetch %s',
    async (_name, concurrency) => {
      const { client, calls } = createClient();
      const prefetcher = createItemDetailPrefetcher({
        client,
        signatureStore: createSignatureStore(),
        hasLocalCopy: async () => false,
        concurrency,
        onNetworkFailure: jest.fn(),
      });
      const withoutRelated = target('listed-twice');
      const withRelated = {
        ...target('listed-twice'),
        loadsRelatedPullRequests: true,
      };

      await prefetcher.enqueue([target('first'), withoutRelated]);
      await prefetcher.enqueue([withRelated]);
      await flushAll();

      expect(
        calls
          .filter((call) => call.url === 'listed-twice')
          .map((call) => call.method),
      ).toContain('fetchRelatedPrs');
    },
  );

  it('never runs more than the configured number of item fetches at once', async () => {
    const { client, maxInFlight } = createClient();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => true,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue(
      Array.from({ length: 10 }, (_unused, index) => target(`u${index}`)),
    );
    await flushAll();

    expect(maxInFlight()).toBeLessThanOrEqual(4);
    expect(prefetcher.pendingCount()).toBe(0);
  });

  it('records the signature only after every endpoint of the item succeeded', async () => {
    const store = createSignatureStore();
    const { client } = createClient({
      failWith: (method) =>
        method === 'fetchComments' ? new Error('HTTP 500') : undefined,
    });
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    await prefetcher.enqueue([target('u-bad')]);
    await flushAll();
    warn.mockRestore();

    expect(store.data).toEqual({});
    expect(prefetcher.pendingCount()).toBe(0);
  });

  it('pauses on a network failure, keeps the item queued, and reports it once', async () => {
      let failing = true;
      const { client, calls } = createClient({
        failWith: (method, url) =>
          failing && url === 'u1' && method === 'fetchItemBody'
            ? new ConsoleNetworkError('Failed to fetch')
            : undefined,
      });
      const onNetworkFailure = jest.fn();
      const store = createSignatureStore();
      const prefetcher = createItemDetailPrefetcher({
        client,
        signatureStore: store,
        hasLocalCopy: async () => true,
        concurrency: 1,
        onNetworkFailure,
      });

      await prefetcher.enqueue([target('u1'), target('u2')]);
      await flushAll();

      expect({
        reported: onNetworkFailure.mock.calls.length,
        attempted: calls
          .map((call) => call.url)
          .filter((url, index, all) => all.indexOf(url) === index),
        pending: prefetcher.pendingCount(),
        recorded: Object.keys(store.data),
      }).toEqual({ reported: 1, attempted: ['u1'], pending: 2, recorded: [] });

      failing = false;
      prefetcher.resume();
      await flushAll();

      expect({
        recorded: Object.keys(store.data).sort(),
        pending: prefetcher.pendingCount(),
      }).toEqual({
        recorded: ['essentials:u1', 'essentials:u2', 'u1', 'u2'],
        pending: 0,
      });
    });

  it('retries a 503 target independently while other targets complete', async () => {
    jest.useFakeTimers();
    try {
      let failing = true;
      const { client, calls } = createClient({
        failWith: (method, url) =>
          failing && url === 'u1' && method === 'fetchItemBody'
            ? new ConsoleUpstreamUnavailableError('HTTP 503', 503)
            : undefined,
      });
      const onNetworkFailure = jest.fn();
      const store = createSignatureStore();
      const prefetcher = createItemDetailPrefetcher({
        client,
        signatureStore: store,
        hasLocalCopy: async () => true,
        concurrency: 1,
        onNetworkFailure,
      });

      await prefetcher.enqueue([target('u1'), target('u2')]);
      await runPendingTimersUntil(() => store.data.u2 === 'sig-u2');

      expect(store.data.u2).toBe('sig-u2');
      expect(store.data.u1).toBeUndefined();
      expect(onNetworkFailure).not.toHaveBeenCalled();

      for (
        let elapsedMs = 0;
        elapsedMs < serverErrorRetryDelayMs(1);
        elapsedMs += 100
      ) {
        await jest.advanceTimersByTimeAsync(100);
      }
      expect(
        calls.filter(
          (call) => call.url === 'u1' && call.method === 'fetchItemBody',
        ),
      ).toHaveLength(2);
      expect(onNetworkFailure).not.toHaveBeenCalled();

      failing = false;
      await runPendingTimersUntil(() => store.data.u1 === 'sig-u1');
      expect(store.data.u1).toBe('sig-u1');
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the previous signature for an item whose refresh failed for a non-network reason', async () => {
    const store = createSignatureStore({ u1: 'old' });
    const { client } = createClient({
      failWith: (method, url) =>
        url === 'u1' && method === 'fetchItemBody'
          ? new Error('HTTP 404')
          : undefined,
    });
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    await prefetcher.enqueue([target('u1', false, 'new')]);
    await flushAll();
    warn.mockRestore();

    expect(store.data).toEqual({ u1: 'old' });
  });

  it('refetches an item whose Cache Storage copy is missing even when its signature matches', async () => {
    const { client, calls } = createClient();
    const store = createSignatureStore({ u1: 'sig' });
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => false,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([target('u1', false, 'sig')]);
    await flushAll();

    expect(new Set(calls.map((call) => call.url))).toEqual(new Set(['u1']));
  });

  it('refetches an item when its updatedAt changed, and does not refetch it while updatedAt is unchanged', async () => {
    const { client, calls } = createClient();
    const store = createSignatureStore();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });
    const first = itemDetailTargetsFromListPayload({
      items: [{ url: 'u1', isPr: false, updatedAt: '2026-11-29T00:00:00Z' }],
    });
    await prefetcher.enqueue(first);
    await flushAll();
    const afterFirst = calls.length;

    await prefetcher.enqueue(first);
    await flushAll();
    const unchangedCalls = calls.length - afterFirst;

    await prefetcher.enqueue(
      itemDetailTargetsFromListPayload({
        items: [{ url: 'u1', isPr: false, updatedAt: '2026-11-29T01:00:00Z' }],
      }),
    );
    await flushAll();

    expect({
      unchangedCalls,
      changedCalls: calls.length - afterFirst - unchangedCalls,
    }).toEqual({
      unchangedCalls: 0,
      changedCalls: 3,
    });
  });
});
