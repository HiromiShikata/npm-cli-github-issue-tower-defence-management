import {
  callWithRateLimitRetry,
  GraphqlRateLimitError,
} from './GraphqlProjectItemRepository';
import {
  fetchWithGitHubRateLimitRetry,
  GitHubRateLimitError,
} from './githubRateLimitRetry';
import {
  isRateLimitWaitAllowed,
  runWithoutRateLimitWait,
} from './githubRateLimitWaitPolicy';

describe('githubRateLimitWaitPolicy', () => {
  it('allows rate-limit waiting outside the pressed-operation context', () => {
    expect(isRateLimitWaitAllowed()).toBe(true);
  });

  it('rethrows GraphQL rate limits without waiting inside the pressed-operation context', async () => {
    const request = jest
      .fn()
      .mockRejectedValue(new GraphqlRateLimitError('quota exhausted'));

    await expect(
      runWithoutRateLimitWait(() => callWithRateLimitRetry(request)),
    ).rejects.toBeInstanceOf(GraphqlRateLimitError);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('rethrows REST rate limits without waiting inside the pressed-operation context', async () => {
    const request = jest
      .fn()
      .mockResolvedValue(new Response('limited', { status: 429 }));
    const sleep = jest.fn(async () => undefined);

    await expect(
      runWithoutRateLimitWait(() =>
        fetchWithGitHubRateLimitRetry(
          request,
          async () => sleep(),
          () => 0,
        ),
      ),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);
    expect(request).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('keeps REST retry waiting outside the pressed-operation context', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(
        new Response('limited', {
          status: 429,
          headers: { 'retry-after': '1' },
        }),
      )
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const sleep = jest.fn(async () => undefined);

    await expect(
      fetchWithGitHubRateLimitRetry(
        request,
        sleep,
        () => 0,
        false,
        false,
        undefined,
        {},
      ),
    ).resolves.toMatchObject({ status: 200 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('rethrows GraphQL rate limits immediately when the context is nested', async () => {
    await expect(
      runWithoutRateLimitWait(async () => {
        expect(isRateLimitWaitAllowed()).toBe(false);
        await callWithRateLimitRetry(async () => {
          throw new GraphqlRateLimitError('quota exhausted');
        });
      }),
    ).rejects.toThrow('quota exhausted');
  });
});
