import type { Project } from '../entities/Project';
import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';
import type { DispatchCycleFailure } from './StartPreparationUseCase';

const rateLimitError = (url: string): Error =>
  new Error(
    `Failed to fetch comments for ${url}: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2024-01-01T00:59:00.000Z)`,
  );

describe('StartPreparationUseCase.run isolates per-issue REST failures', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('keeps dispatching the other issue and surfaces the failure with its URL when posting the author-not-allowed comment hits a rate limit', async () => {
    const harness = createHarness([0]);
    const project: Project = await harness.projectRepository.getByUrl(
      parameters.projectUrl,
    );
    const storyObjectMap =
      await harness.issueRepository.getStoryObjectMap(project);
    const [strangerIssue, allowedIssue] = Array.from(storyObjectMap.values())[0]
      .issues;
    strangerIssue.author = 'stranger';
    harness.issueRepository.getIssueOrPullRequestComments.mockImplementation(
      async (url: string) => {
        if (url === strangerIssue.url) {
          throw rateLimitError(url);
        }
        return [];
      },
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const thrown = await harness.useCase.run(parameters).then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown instanceof AggregateError ? thrown.message : '').toContain(
      strangerIssue.url,
    );
    expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    expect(
      harness.issueRepository.updateStatus.mock.calls.map(
        ([, issue]) => issue.url,
      ),
    ).toContain(allowedIssue.url);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(strangerIssue.url),
      expect.any(Error),
    );
  });

  it('keeps the other candidates and records the failure with its URL when fetching related open pull requests hits a rate limit for one candidate', async () => {
    const harness = createHarness([]);
    const failedUrl = 'https://github.com/user/repo/issues/1';
    const okUrl = 'https://github.com/user/repo/issues/2';
    harness.issueRepository.findRelatedOpenPRs.mockImplementation(
      async (url: string) => {
        if (url === failedUrl) {
          throw rateLimitError(url);
        }
        return [];
      },
    );
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const failures: DispatchCycleFailure[] = [];

    const sources = await harness.useCase.fetchSpawnCandidateBranchSources(
      [failedUrl, okUrl],
      new Set([failedUrl, okUrl]),
      failures,
    );

    expect(Array.from(sources.keys())).toEqual([okUrl]);
    expect(failures).toHaveLength(1);
    expect(failures[0].description).toContain(failedUrl);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(failedUrl),
      expect.any(Error),
    );
  });
});
