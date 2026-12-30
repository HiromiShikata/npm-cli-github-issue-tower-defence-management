import { HTTPError, type Options } from 'ky';
import { AsyncLocalStorage } from 'node:async_hooks';

const rateLimitWaitPolicy = new AsyncLocalStorage<boolean>();

export const runWithoutRateLimitWait = <T>(task: () => T): T =>
  rateLimitWaitPolicy.run(false, task);

export const isRateLimitWaitAllowed = (): boolean =>
  rateLimitWaitPolicy.getStore() !== false;

export const rateLimitWaitKyOptions = (): Pick<Options, 'retry'> =>
  isRateLimitWaitAllowed()
    ? {}
    : {
        retry: {
          shouldRetry: ({ error }) =>
            error instanceof HTTPError &&
            (error.response.status === 429 || error.response.status === 403)
              ? false
              : undefined,
        },
      };
