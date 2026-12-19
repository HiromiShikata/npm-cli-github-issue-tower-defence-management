import {
  extractProjectOwner,
  extractRepositoryReference,
} from './consoleGithubTokenResolver';

export type QueuedWriteRoute =
  { kind: 'project' } | { kind: 'repository'; owner: string; repo: string };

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
