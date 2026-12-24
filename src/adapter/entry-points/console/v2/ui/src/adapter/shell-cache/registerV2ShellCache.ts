export const V2_BASE_PATH = '/v2/';
export const V2_SERVICE_WORKER_URL = '/v2/sw.js';

export const isV2ShellCacheRequestPath = (pathname: string): boolean =>
  pathname.startsWith(V2_BASE_PATH) &&
  pathname !== '/v2/api' &&
  !pathname.startsWith('/v2/api/');

export type V2ShellCacheRegistrationOutcome =
  | { kind: 'registered'; scope: string }
  | { kind: 'unsupported' }
  | { kind: 'failed'; error: unknown };

export const registerV2ShellCache = async (
  container: Pick<ServiceWorkerContainer, 'register'> | undefined,
): Promise<V2ShellCacheRegistrationOutcome> => {
  if (!container) {
    return { kind: 'unsupported' };
  }

  try {
    const registration = await container.register(V2_SERVICE_WORKER_URL, {
      scope: V2_BASE_PATH,
    });
    registration?.waiting?.postMessage({
      type: 'ACTIVATE_WAITING_WORKER_IF_NO_OPEN_PAGE',
    });
    return { kind: 'registered', scope: V2_BASE_PATH };
  } catch (error) {
    return { kind: 'failed', error };
  }
};
