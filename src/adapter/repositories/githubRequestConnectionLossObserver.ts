import { AsyncLocalStorage } from 'node:async_hooks';

type GithubRequestConnectionLossContext = (
  requestSentAtMilliseconds: number,
) => void;

const githubRequestConnectionLossContext =
  new AsyncLocalStorage<GithubRequestConnectionLossContext>();

export const observeGithubRequestConnectionLoss = <T>(
  onConnectionLost: GithubRequestConnectionLossContext,
  task: () => T,
): T => githubRequestConnectionLossContext.run(onConnectionLost, task);

export const reportGithubRequestConnectionLost = (
  requestSentAtMilliseconds: number,
): void => {
  githubRequestConnectionLossContext
    .getStore()
    ?.call(undefined, requestSentAtMilliseconds);
};

export const githubRequestConnectionLossKyOptions = (): {
  fetch?: typeof globalThis.fetch;
} => {
  if (githubRequestConnectionLossContext.getStore() === undefined) return {};
  return {
    fetch: (input, init) => {
      const requestSentAtMilliseconds = Date.now();
      return globalThis.fetch(input, init).catch((error: unknown) => {
        reportGithubRequestConnectionLost(requestSentAtMilliseconds);
        throw error;
      });
    },
  };
};
