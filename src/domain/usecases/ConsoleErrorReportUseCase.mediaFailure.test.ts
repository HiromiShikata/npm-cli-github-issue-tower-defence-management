import { mock } from 'jest-mock-extended';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { ConsoleErrorReportUseCase } from './ConsoleErrorReportUseCase';

const owner = 'test-owner';
const repo = 'test-repo';
const imageUrl = 'https://github.com/test-owner/test-repo/assets/image-1';
const openIssueState = {
  state: 'open',
  merged: false,
  isPullRequest: false,
  title: '',
  stateReason: '',
};

const createRepository = () => {
  const repository = mock<IssueRepository>();
  repository.searchIssue.mockResolvedValue([]);
  repository.getIssueOrPullRequestComments.mockResolvedValue([]);
  repository.getIssueOrPullRequestState.mockResolvedValue(openIssueState);
  repository.createNewIssue.mockResolvedValue(17);
  repository.createCommentByUrl.mockResolvedValue({
    id: 1,
    author: 'bot',
    body: '',
    createdAt: new Date(0),
  });
  return repository;
};

const mediaFailure = (cause: string | null): Error => {
  const error = new Error(`media load failed: ${cause}`);
  error.name = 'MediaLoadFailure';
  return error;
};

describe('ConsoleErrorReportUseCase media failure reports', () => {
  test('creates one issue when no open issue exists', async () => {
    const repository = createRepository();
    const useCase = new ConsoleErrorReportUseCase(repository);

    await useCase.run({
      error: mediaFailure('not_found'),
      owner,
      repo,
      requestPath: imageUrl,
      requestBody: { cause: 'not_found', attempts: 5, imageUrl },
    });

    expect(repository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(repository.createCommentByUrl).not.toHaveBeenCalled();
  });

  test('does not create or comment for a repeated cause while its issue is open', async () => {
    const repository = createRepository();
    const useCase = new ConsoleErrorReportUseCase(repository);
    const first = mediaFailure('not_found');

    const requestBody = { cause: 'not_found' };
    await useCase.run({
      error: first,
      owner,
      repo,
      requestPath: imageUrl,
      requestBody,
    });
    await useCase.run({
      error: first,
      owner,
      repo,
      requestPath: imageUrl,
      requestBody,
    });

    expect(repository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(repository.createCommentByUrl).not.toHaveBeenCalled();
  });

  test('uses a stable cause title without image-specific values or attempt counts', async () => {
    const repository = createRepository();
    const useCase = new ConsoleErrorReportUseCase(repository);

    await useCase.run({
      error: mediaFailure('forbidden'),
      owner,
      repo,
      requestPath: imageUrl,
      requestBody: { cause: 'forbidden', attempts: 8, imageUrl },
    });

    const title = repository.createNewIssue.mock.calls[0]?.[2] ?? '';
    expect(title).toContain('forbidden');
    expect(title).not.toContain(imageUrl);
    expect(title).not.toContain('8');
    expect(title).not.toContain('item');
  });

  test('creates separate issues for different causes', async () => {
    const repository = createRepository();
    const useCase = new ConsoleErrorReportUseCase(repository);

    await useCase.run({
      error: mediaFailure('not_found'),
      owner,
      repo,
      requestPath: imageUrl,
    });
    await useCase.run({
      error: mediaFailure('authentication'),
      owner,
      repo,
      requestPath: imageUrl,
    });

    expect(repository.createNewIssue).toHaveBeenCalledTimes(2);
    const titles = repository.createNewIssue.mock.calls.map((call) => call[2]);
    expect(titles[0]).toContain('not_found');
    expect(titles[1]).toContain('authentication');
  });

  test.each(['upstream_error', 'timeout', 'client_error'])(
    'creates an issue for a connected %s lasting ten minutes',
    async (cause) => {
      const repository = createRepository();
      const useCase = new ConsoleErrorReportUseCase(repository);

      await useCase.run({
        error: mediaFailure(cause),
        owner,
        repo,
        requestPath: imageUrl,
        requestBody: {
          cause,
          online: true,
          at: new Date().toISOString(),
          failureDurationMs: 600000,
        },
      });

      expect(repository.createNewIssue).toHaveBeenCalledTimes(1);
    },
  );

  test.each([599999, undefined])(
    'does not create an issue when a connected persistent failure duration is %s',
    async (failureDurationMs) => {
      const repository = createRepository();
      const useCase = new ConsoleErrorReportUseCase(repository);

      await useCase.run({
        error: mediaFailure('upstream_error'),
        owner,
        repo,
        requestPath: imageUrl,
        requestBody: {
          cause: 'upstream_error',
          online: true,
          at: new Date().toISOString(),
          ...(failureDurationMs === undefined ? {} : { failureDurationMs }),
        },
      });

      expect(repository.createNewIssue).not.toHaveBeenCalled();
    },
  );

  test('creates an issue for an unknown connected failure lasting ten minutes', async () => {
    const repository = createRepository();
    const useCase = new ConsoleErrorReportUseCase(repository);

    await useCase.run({
      error: mediaFailure(null),
      owner,
      repo,
      requestPath: imageUrl,
      requestBody: {
        cause: null,
        online: true,
        at: new Date().toISOString(),
        failureDurationMs: 600000,
      },
    });

    expect(repository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(repository.createNewIssue.mock.calls[0]?.[2]).toContain('unknown');
  });

  test('does not create an issue for a network-unreachable failure', async () => {
    const repository = createRepository();
    const useCase = new ConsoleErrorReportUseCase(repository);

    await useCase.run({
      error: mediaFailure('network_unreachable'),
      owner,
      repo,
      requestPath: imageUrl,
      requestBody: {
        cause: 'network_unreachable',
        online: false,
        at: new Date().toISOString(),
      },
    });

    expect(repository.createNewIssue).not.toHaveBeenCalled();
  });
});
