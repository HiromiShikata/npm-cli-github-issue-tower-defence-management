import { AsyncLocalStorage } from 'node:async_hooks';
import {
  extractProjectOwner,
  extractRepositoryReference,
} from './consoleGithubTokenResolver';
import type { RateLimitQueuedWrite } from '../../repositories/issue/rateLimitWriteQueue';

export type QueuedWriteRoute =
  { kind: 'project' } | { kind: 'repository'; owner: string; repo: string };

const expectedStatusNameStorage = new AsyncLocalStorage<string | null>();

export const runWithExpectedStatusName = <T>(
  statusName: string | null,
  task: () => Promise<T>,
): Promise<T> => expectedStatusNameStorage.run(statusName, task);

export const currentExpectedStatusName = (): string | null =>
  expectedStatusNameStorage.getStore() ?? null;

export const hasExpectedStatusNameContext = (): boolean =>
  expectedStatusNameStorage.getStore() !== undefined;

export const createLiveStatusReplayGuard =
  (params: {
    readLiveStatusName: (tokenKey: string) => Promise<string | null>;
    log: (line: string) => void;
  }): ((item: RateLimitQueuedWrite) => Promise<boolean>) =>
  async (item) => {
    if (item.method !== 'updateStatus') return true;
    if (!Object.prototype.hasOwnProperty.call(item, 'expectedStatusName')) {
      params.log(
        `[console-write-queue] id=${item.id} issue=${item.tokenKey} skipped unrecorded expected status`,
      );
      return false;
    }
    const liveStatusName = await params.readLiveStatusName(item.tokenKey);
    const expectedStatusName = item.expectedStatusName;
    if (expectedStatusName === null && liveStatusName === null) return true;
    if (
      typeof expectedStatusName === 'string' &&
      liveStatusName?.toLowerCase() === expectedStatusName.toLowerCase()
    )
      return true;
    params.log(
      `[console-write-queue] id=${item.id} issue=${item.tokenKey} expectedStatus=${expectedStatusName} liveStatus=${liveStatusName} skipped`,
    );
    return false;
  };

export const routeQueuedWriteTokenKey = (
  tokenKey: string,
): QueuedWriteRoute | null => {
  if (tokenKey.includes('/projects/')) {
    return extractProjectOwner(tokenKey) === null ? null : { kind: 'project' };
  }
  const reference = extractRepositoryReference(tokenKey);
  return reference === null
    ? null
    : { kind: 'repository', owner: reference.owner, repo: reference.repo };
};

export const resolveQueuedWriteMethods = (
  target: object,
  methodNames: readonly string[],
): Record<string, (...args: unknown[]) => Promise<unknown>> => {
  const methods: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const methodName of methodNames) {
    let current: object | null = target;
    let method: unknown;
    while (current !== null) {
      const descriptor = Object.getOwnPropertyDescriptor(current, methodName);
      if (descriptor !== undefined) {
        method = descriptor.value;
        break;
      }
      current = Reflect.getPrototypeOf(current);
    }
    if (typeof method === 'function') {
      methods[methodName] = (...args: unknown[]) => {
        try {
          return Promise.resolve(Reflect.apply(method, target, args));
        } catch (error) {
          return Promise.reject(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      };
    }
  }
  return methods;
};

export const createQueuedWriteTargetResolver =
  (params: {
    resolveProjectTarget: (projectUrl: string) => object;
    resolveRepositoryTarget: (
      owner: string,
      repo: string,
    ) => object | undefined;
    projectMethodNames: readonly string[];
    repositoryMethodNames: readonly string[];
  }): ((
    tokenKey: string,
  ) => Record<string, (...args: unknown[]) => Promise<unknown>> | undefined) =>
  (tokenKey) => {
    const route = routeQueuedWriteTokenKey(tokenKey);
    if (route === null) return undefined;
    if (route.kind === 'project') {
      return resolveQueuedWriteMethods(
        params.resolveProjectTarget(tokenKey),
        params.projectMethodNames,
      );
    }
    const target = params.resolveRepositoryTarget(route.owner, route.repo);
    return target === undefined
      ? undefined
      : resolveQueuedWriteMethods(target, params.repositoryMethodNames);
  };
