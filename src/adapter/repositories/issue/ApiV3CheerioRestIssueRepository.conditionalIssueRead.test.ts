import { mock } from 'jest-mock-extended';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';

const makeRepository = () => {
  const cache = mock<LocalStorageCacheRepository>();
  cache.withLock.mockImplementation((_key, fn) => fn());
  return new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    mock<GraphqlProjectItemRepository>(),
    cache,
    mock<ProjectRepository>(),
    mock<DateRepository>(),
    mock<LocalStorageRepository>(),
    'dummy',
    jest.fn().mockResolvedValue(undefined),
  );
};
const issueUrl = (n: number) => `https://github.com/o/r/issues/${n}`;
const response = (body: unknown, etag?: string) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: etag ? { etag } : {},
  });

describe('conditional issue reads', () => {
  afterEach(() => jest.restoreAllMocks());
  it('revalidates body with the prior etag and returns cached body on 304', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(response({ body: 'old' }, 'etag-body'))
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    expect(
      await makeRepository().getIssueOrPullRequestBody(issueUrl(9101)),
    ).toBe('old');
    expect(
      await makeRepository().getIssueOrPullRequestBody(issueUrl(9101)),
    ).toBe('old');
    expect(fetchMock.mock.calls[1][1]?.headers).toEqual(
      expect.objectContaining({ 'If-None-Match': 'etag-body' }),
    );
  });
  it('coalesces concurrent body reads into one fetch', async () => {
    let resolve!: (value: Response) => void;
    const fetchMock = jest.spyOn(global, 'fetch').mockReturnValueOnce(
      new Promise<Response>((r) => {
        resolve = r;
      }),
    );
    const repository = makeRepository();
    const reads = [
      repository.getIssueOrPullRequestBody(issueUrl(9102)),
      repository.getIssueOrPullRequestBody(issueUrl(9102)),
    ];
    resolve(response({ body: 'same' }, 'etag-concurrent'));
    await expect(Promise.all(reads)).resolves.toEqual(['same', 'same']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('coalesces concurrent body and state reads', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        response(
          { body: 'same', state: 'OPEN', title: 'title', state_reason: null },
          'etag-mixed',
        ),
      );
    const repository = makeRepository();
    await expect(
      Promise.all([
        repository.getIssueOrPullRequestBody(issueUrl(9103)),
        repository.getIssueOrPullRequestState(issueUrl(9103)),
      ]),
    ).resolves.toEqual([
      'same',
      {
        state: 'OPEN',
        merged: false,
        isPullRequest: false,
        title: 'title',
        stateReason: '',
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
