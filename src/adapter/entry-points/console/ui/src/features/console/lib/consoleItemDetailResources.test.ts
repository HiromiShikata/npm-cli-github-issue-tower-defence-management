import {
  consoleItemDetailCacheKeys,
  hasLocalItemDetailCopy,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  itemDetailTargetsFromListPayload,
} from './consoleItemDetailPrefetch';
import { itemDetailLoadsRelatedPullRequests } from './consoleItemDetailResources';

class FakeResponse {
  readonly body: string;
  constructor(body: string) {
    this.body = body;
  }
  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

const installFakeCaches = () => {
  const entries = new Map<string, string>();
  const cache = {
    match: async (url: string) =>
      entries.has(url) ? new FakeResponse(entries.get(url) ?? '') : undefined,
  };
  Object.defineProperty(globalThis, 'caches', {
    value: { open: async () => cache },
    configurable: true,
    writable: true,
  });
  return entries;
};

const issueUrl = 'https://github.com/o/r/issues/2';
const relatedPrUrl = 'https://github.com/o/r/pull/9';
const keyOf = (apiPath: string, url: string): string =>
  `${apiPath}?url=${encodeURIComponent(url)}`;

describe('itemDetailLoadsRelatedPullRequests', () => {
  it.each([
    ['pull request', true, 0, null, false],
    ['pull request on the Awaiting Owner list', true, 3, 'prs', false],
    ['issue without related pull requests', false, 0, null, false],
    ['issue with a listed open pull request', false, 1, null, true],
    ['issue on the Awaiting Owner list', false, 0, 'prs', true],
    ['issue on another list', false, 0, 'queued', false],
  ] as const)(
    'decides %s',
    (_name, isPr, relatedOpenPullRequestCount, tab, expected) => {
      expect(
        itemDetailLoadsRelatedPullRequests({
          isPr,
          relatedOpenPullRequestCount,
          tab,
        }),
      ).toBe(expected);
    },
  );
});

describe('consoleItemDetailCacheKeys', () => {
  it('lists the related pull request key only for an item that loads related pull requests', () => {
    const encoded = encodeURIComponent(issueUrl);
    expect({
      withRelated: consoleItemDetailCacheKeys(issueUrl, {
        isPr: false,
        loadsRelatedPullRequests: true,
      }),
      pullRequest: consoleItemDetailCacheKeys(issueUrl, {
        isPr: true,
        loadsRelatedPullRequests: false,
      }),
    }).toEqual({
      withRelated: [
        `/api/itembody?url=${encoded}`,
        `/api/comments?url=${encoded}`,
        `/api/crossreferences?url=${encoded}`,
        `/api/issuetitle?url=${encoded}`,
        `/api/relatedprs?url=${encoded}`,
      ],
      pullRequest: [
        `/api/itembody?url=${encoded}`,
        `/api/comments?url=${encoded}`,
        `/api/crossreferences?url=${encoded}`,
        `/api/issuetitle?url=${encoded}`,
        `/api/prfiles?url=${encoded}`,
        `/api/prcommits?url=${encoded}`,
        `/api/pullrequeststatus?url=${encoded}`,
      ],
    });
  });
});

describe('hasLocalItemDetailCopy', () => {
  const target = {
    url: issueUrl,
    isPr: false,
    loadsRelatedPullRequests: true,
  };

  it('is incomplete until the related pull requests and their files and commits are stored', async () => {
    const entries = installFakeCaches();
    for (const apiPath of [
      '/api/itembody',
      '/api/comments',
      '/api/crossreferences',
      '/api/issuetitle',
    ]) {
      entries.set(keyOf(apiPath, issueUrl), '{}');
    }
    const withoutRelated = await hasLocalItemDetailCopy(target);
    entries.set(
      keyOf('/api/relatedprs', issueUrl),
      JSON.stringify({
        relatedPullRequests: [
          { url: relatedPrUrl, ciStatusAvailability: 'AVAILABLE' },
        ],
      }),
    );
    const withoutRelatedFiles = await hasLocalItemDetailCopy(target);
    entries.set(keyOf('/api/prfiles', relatedPrUrl), '{}');
    const withoutRelatedCommits = await hasLocalItemDetailCopy(target);
    entries.set(keyOf('/api/prcommits', relatedPrUrl), '{}');
    const complete = await hasLocalItemDetailCopy(target);

    expect({
      withoutRelated,
      withoutRelatedFiles,
      withoutRelatedCommits,
      complete,
    }).toEqual({
      withoutRelated: false,
      withoutRelatedFiles: false,
      withoutRelatedCommits: false,
      complete: true,
    });
  });

  it('needs no related pull request copy for an issue that does not load them', async () => {
    const entries = installFakeCaches();
    for (const apiPath of [
      '/api/itembody',
      '/api/comments',
      '/api/crossreferences',
      '/api/issuetitle',
    ]) {
      entries.set(keyOf(apiPath, issueUrl), '{}');
    }

    await expect(
      hasLocalItemDetailCopy({ ...target, loadsRelatedPullRequests: false }),
    ).resolves.toBe(true);
  });
});

describe('hasLocalItemDetailCopy with an unreadable stored related pull request list', () => {
  it('reports the copy as incomplete and warns', async () => {
    const entries = installFakeCaches();
    for (const apiPath of [
      '/api/itembody',
      '/api/comments',
      '/api/crossreferences',
      '/api/issuetitle',
    ]) {
      entries.set(keyOf(apiPath, issueUrl), '{}');
    }
    entries.set(
      keyOf('/api/relatedprs', issueUrl),
      JSON.stringify({ relatedPullRequests: [{ url: relatedPrUrl }] }),
    );
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    const result = await hasLocalItemDetailCopy({
      url: issueUrl,
      isPr: false,
      loadsRelatedPullRequests: true,
    });

    expect({ result, warned: warn.mock.calls.length }).toEqual({
      result: false,
      warned: 1,
    });
    warn.mockRestore();
  });
});

describe('prefetch of the Awaiting Owner list', () => {
  it('fetches the related pull requests of every issue even without a listed open pull request', async () => {
    const methods: string[] = [];
    const record = (method: string) => async () => {
      methods.push(method);
      return method === 'fetchItemBody' ? '' : ([] as never);
    };
    const client = {
      fetchItemBody: record('fetchItemBody'),
      fetchCrossReferences: async () => [],
      fetchComments: record('fetchComments'),
      fetchPrFiles: record('fetchPrFiles'),
      fetchPrCommits: record('fetchPrCommits'),
      fetchRelatedPrs: record('fetchRelatedPrs'),
      fetchIssueState: record('fetchIssueState'),
      fetchPullRequestStatus: record('fetchPullRequestStatus'),
    };
    const prefetcher = createItemDetailPrefetcher({
      client: client as never,
      signatureStore: { load: () => ({}), save: () => undefined },
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue(
      itemDetailTargetsFromListPayload(
        { items: [{ url: 'https://github.com/o/r/issues/4', isPr: false }] },
        'prs',
      ),
    );
    for (let index = 0; index < 50; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(methods).toContain('fetchRelatedPrs');
  });
});
