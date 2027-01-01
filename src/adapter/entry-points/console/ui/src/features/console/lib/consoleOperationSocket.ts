import { ConsoleNetworkError } from './consoleApi';

export const CONSOLE_SOCKET_OPEN_TIMEOUT_MS = 4_000;
export const CONSOLE_SOCKET_HEDGE_DELAY_MS = 500;
export const CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS = 15_000;
export const CONSOLE_SOCKET_STAGGER_MS = 2_500;
export const CONSOLE_SOCKET_MAX_OPEN_ATTEMPTS = 6;
export const CONSOLE_STATUS_FETCH_TIMEOUT_MS = 2_000;

export type ConsoleSocketReply = { statusCode: number; payload: unknown };

export const sendConsoleOperationOverNewSocket = (input: {
  apiPath: string;
  body: Record<string, unknown>;
  predecessorActionId?: string;
  signal?: AbortSignal;
}): Promise<{ statusCode: number; payload: unknown }> =>
  new Promise((resolve, reject) => {
    if (typeof WebSocket === 'undefined' || input.signal?.aborted === true) {
      reject(new ConsoleNetworkError('WebSocket unavailable or aborted'));
      return;
    }
    let socket: WebSocket;
    try {
      const url = new URL('/api/operations/ws', window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(url.toString());
    } catch {
      reject(new ConsoleNetworkError('WebSocket connection failed'));
      return;
    }
    let settled = false;
    const finish = (result?: {
      statusCode: number;
      payload: unknown;
    }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', abort);
      socket.onclose = null;
      socket.onerror = null;
      socket.close();
      if (result === undefined)
        reject(new ConsoleNetworkError('WebSocket request failed'));
      else resolve(result);
    };
    const abort = (): void => finish();
    let timer = setTimeout(abort, CONSOLE_SOCKET_OPEN_TIMEOUT_MS);
    input.signal?.addEventListener('abort', abort, { once: true });
    socket.onopen = () => {
      clearTimeout(timer);
      timer = setTimeout(abort, CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS);
      try {
        socket.send(
          JSON.stringify({
            apiPath: input.apiPath,
            body: input.body,
            ...(input.predecessorActionId === undefined
              ? {}
              : { predecessorActionId: input.predecessorActionId }),
          }),
        );
      } catch {
        finish();
      }
    };
    socket.onmessage = (event) => {
      try {
        const value: unknown = JSON.parse(String(event.data));
        if (
          typeof value !== 'object' ||
          value === null ||
          typeof (value as { statusCode?: unknown }).statusCode !== 'number' ||
          !('payload' in value)
        ) {
          finish();
          return;
        }
        finish(value as { statusCode: number; payload: unknown });
      } catch {
        finish();
      }
    };
    socket.onerror = abort;
    socket.onclose = abort;
  });

export const sendConsoleOperationOverStaggeredSockets = (input: {
  apiPath: string;
  body: Record<string, unknown>;
  predecessorActionId?: string;
  signal?: AbortSignal;
}): Promise<{ statusCode: number; payload: unknown }> =>
  new Promise((resolve, reject) => {
    if (typeof WebSocket === 'undefined' || input.signal?.aborted === true) {
      reject(new ConsoleNetworkError('WebSocket unavailable or aborted'));
      return;
    }
    const attempts = new AbortController();
    let openAttempts = 0;
    let settled = false;
    let interval: ReturnType<typeof setInterval> | undefined;
    const isVisible = (): boolean =>
      typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const startAttempt = (): void => {
      if (settled || !isVisible()) return;
      if (openAttempts >= CONSOLE_SOCKET_MAX_OPEN_ATTEMPTS) return;
      openAttempts += 1;
      sendConsoleOperationOverNewSocket({
        apiPath: input.apiPath,
        body: input.body,
        predecessorActionId: input.predecessorActionId,
        signal: attempts.signal,
      }).then(
        (result) => finish(result),
        () => {
          openAttempts -= 1;
        },
      );
    };
    const onVisibilityChange = (): void => {
      if (isVisible()) startAttempt();
    };
    const abort = (): void => finish();
    const finish = (result?: {
      statusCode: number;
      payload: unknown;
    }): void => {
      if (settled) return;
      settled = true;
      clearInterval(interval);
      input.signal?.removeEventListener('abort', abort);
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', onVisibilityChange);
      attempts.abort();
      if (result === undefined)
        reject(new ConsoleNetworkError('WebSocket request aborted'));
      else resolve(result);
    };
    input.signal?.addEventListener('abort', abort, { once: true });
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', onVisibilityChange);
    startAttempt();
    interval = setInterval(startAttempt, CONSOLE_SOCKET_STAGGER_MS);
  });

const actionRetries = new Map<string, AbortController>();
const actionRetryListeners = new Set<() => void>();

export const subscribeConsoleActionRetryResponse = (
  listener: () => void,
): (() => void) => {
  actionRetryListeners.add(listener);
  return () => {
    actionRetryListeners.delete(listener);
  };
};

export const stopConsoleActionRetry = (actionId: string): void => {
  const controller = actionRetries.get(actionId);
  actionRetries.delete(actionId);
  controller?.abort();
};

export const startConsoleActionRetry = (input: {
  actionId: string;
  apiPath: string;
  body: Record<string, unknown>;
  predecessorActionId?: string;
}): void => {
  if (
    typeof WebSocket === 'undefined' ||
    (typeof document !== 'undefined' && document.visibilityState === 'hidden')
  )
    return;
  stopConsoleActionRetry(input.actionId);
  const controller = new AbortController();
  actionRetries.set(input.actionId, controller);
  const onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden')
      stopConsoleActionRetry(input.actionId);
  };
  if (typeof document !== 'undefined')
    document.addEventListener('visibilitychange', onVisibilityChange);
  void sendConsoleOperationOverStaggeredSockets({
    ...input,
    signal: controller.signal,
  })
    .then(
      () => {
        if (actionRetries.get(input.actionId) !== controller) return;
        stopConsoleActionRetry(input.actionId);
        for (const listener of actionRetryListeners) listener();
      },
      () => undefined,
    )
    .finally(() => {
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', onVisibilityChange);
      if (actionRetries.get(input.actionId) === controller)
        actionRetries.delete(input.actionId);
    });
};

export const createStatusSocketFallback = (input: {
  apiPath: string;
  body: Record<string, unknown>;
  signal?: AbortSignal;
}): {
  ask: (
    fetchReply: () => Promise<ConsoleSocketReply | null>,
  ) => Promise<ConsoleSocketReply | null>;
} => {
  let attempts = new AbortController();
  let socketAttempt: Promise<ConsoleSocketReply | null> | undefined;
  const stopAttempts = (): void => attempts.abort();
  input.signal?.addEventListener('abort', stopAttempts, { once: true });
  const ask = async (
    fetchReply: () => Promise<ConsoleSocketReply | null>,
  ): Promise<ConsoleSocketReply | null> => {
    let reply: ConsoleSocketReply | null;
    try {
      reply =
        socketAttempt === undefined
          ? await fetchReply()
          : await Promise.race([fetchReply(), socketAttempt]);
    } catch (cause: unknown) {
      attempts.abort();
      socketAttempt = undefined;
      attempts = new AbortController();
      throw cause;
    }
    if (reply !== null) {
      attempts.abort();
      attempts = new AbortController();
      socketAttempt = undefined;
      return reply;
    }
    if (
      socketAttempt === undefined &&
      typeof WebSocket !== 'undefined' &&
      input.signal?.aborted !== true
    )
      socketAttempt = sendConsoleOperationOverStaggeredSockets({
        apiPath: input.apiPath,
        body: input.body,
        signal: attempts.signal,
      }).then(
        (result) => result,
        () => null,
      );
    return null;
  };
  return { ask };
};

export const resolveBeforeDeadline = <T>(
  work: Promise<T | null>,
  deadlineMs: number,
  controller: AbortController,
): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, deadlineMs);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
};
