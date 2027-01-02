import { ConsoleNetworkError } from './consoleApi';

export const CONSOLE_SOCKET_OPEN_TIMEOUT_MS = 4_000;
export const CONSOLE_SOCKET_HEDGE_DELAY_MS = 500;
export const CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS = 15_000;
export const CONSOLE_SOCKET_STAGGER_MS = 2_500;
export const CONSOLE_SOCKET_MAX_OPEN_ATTEMPTS = 6;
export const CONSOLE_STATUS_FETCH_TIMEOUT_MS = 2_000;

export type ConsoleSocketReply = { statusCode: number; payload: unknown };

type SharedSocketRequest = {
  requestId: string;
  envelope: Record<string, unknown>;
  resolve: (result: ConsoleSocketReply) => void;
  reject: (cause: ConsoleNetworkError) => void;
  signal?: AbortSignal;
  sentOn: Set<WebSocket>;
  answered: boolean;
  timer?: ReturnType<typeof setTimeout>;
  abort: () => void;
};

type SharedSocketState = {
  socket: WebSocket;
  open: boolean;
  closed: boolean;
  createdAt: number;
  openTimer?: ReturnType<typeof setTimeout>;
  firstRequest?: SharedSocketRequest;
};

const sharedRequests: SharedSocketRequest[] = [];
const sharedSockets = new Set<SharedSocketState>();
let sharedConnecting: SharedSocketState | undefined;
let sharedSendChannel: SharedSocketState | undefined;
let sharedConnectionTimer: ReturnType<typeof setTimeout> | undefined;
let sharedLastConnectionStartedAt = Number.NEGATIVE_INFINITY;
let sharedRequestSequence = 0;

const sharedSocketIsVisible = (): boolean =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden';

const sharedRequestIsPending = (request: SharedSocketRequest): boolean =>
  !request.answered && sharedRequests.includes(request);

const sharedHasPendingRequest = (): boolean =>
  sharedRequests.some(
    (request) =>
      sharedRequestIsPending(request) &&
      request.sentOn.size < CONSOLE_SOCKET_MAX_OPEN_ATTEMPTS,
  );

const sharedRequestForReply = (
  state: SharedSocketState,
  requestId: string | undefined,
): SharedSocketRequest | undefined => {
  if (requestId !== undefined)
    return sharedRequests.find(
      (request) =>
        request.requestId === requestId && sharedRequestIsPending(request),
    );
  if (state.firstRequest === undefined) {
    const pending = sharedRequests.filter(sharedRequestIsPending);
    return pending.length === 1 ? pending[0] : undefined;
  }
  return sharedRequestIsPending(state.firstRequest)
    ? state.firstRequest
    : undefined;
};

// The only place a shared socket ends. It removes the socket from every
// shared reference and timer, and detaches its unanswered operations so they
// are sent again on the next connection.
const closeSharedSocket = (state: SharedSocketState): void => {
  if (state.closed) return;
  state.closed = true;
  clearTimeout(state.openTimer);
  sharedSockets.delete(state);
  if (sharedConnecting === state) sharedConnecting = undefined;
  if (sharedSendChannel === state) sharedSendChannel = undefined;
  for (const request of sharedRequests) request.sentOn.delete(state.socket);
  state.socket.close();
};

// An open socket is closed after a reply only when no unanswered operation was
// sent on it. A connecting socket is never closed here; it is closed only when
// no operation waits at all (see finishSharedRequest).
const closeSharedSocketIfUnused = (state: SharedSocketState): void => {
  if (!state.open) return;
  if (
    sharedRequests.some(
      (request) =>
        request.sentOn.has(state.socket) && sharedRequestIsPending(request),
    )
  )
    return;
  closeSharedSocket(state);
};

// Milliseconds to wait before the next connection may start: 2.5 seconds after
// the previous start. A clock that moved backwards is not a recent start.
const sharedStartGapMs = (): number => {
  const elapsed = Date.now() - sharedLastConnectionStartedAt;
  return elapsed >= 0 && elapsed < CONSOLE_SOCKET_STAGGER_MS
    ? CONSOLE_SOCKET_STAGGER_MS - elapsed
    : 0;
};

const scheduleSharedConnection = (): void => {
  if (
    sharedConnectionTimer !== undefined ||
    sharedConnecting !== undefined ||
    !sharedSocketIsVisible() ||
    !sharedHasPendingRequest()
  )
    return;
  sharedConnectionTimer = setTimeout(() => {
    sharedConnectionTimer = undefined;
    startSharedConnection();
  }, sharedStartGapMs());
};

const finishSharedRequest = (
  request: SharedSocketRequest,
  result?: ConsoleSocketReply,
): void => {
  if (!sharedRequestIsPending(request)) return;
  request.answered = true;
  if (request.timer !== undefined) clearTimeout(request.timer);
  sharedRequests.splice(sharedRequests.indexOf(request), 1);
  request.signal?.removeEventListener('abort', request.abort);
  if (result === undefined)
    request.reject(new ConsoleNetworkError('WebSocket request aborted'));
  else request.resolve(result);
  if (sharedRequests.length === 0 && sharedConnectionTimer !== undefined) {
    clearTimeout(sharedConnectionTimer);
    sharedConnectionTimer = undefined;
  }
  if (sharedRequests.length === 0 && sharedConnecting !== undefined)
    closeSharedSocket(sharedConnecting);
  for (const state of [...sharedSockets]) closeSharedSocketIfUnused(state);
  if (sharedSendChannel === undefined) scheduleSharedConnection();
};

const sendSharedRequest = (
  request: SharedSocketRequest,
  state: SharedSocketState,
): void => {
  if (
    !state.open ||
    state.closed ||
    !sharedRequestIsPending(request) ||
    request.sentOn.has(state.socket) ||
    request.sentOn.size >= CONSOLE_SOCKET_MAX_OPEN_ATTEMPTS
  )
    return;
  try {
    state.socket.send(JSON.stringify(request.envelope));
    request.sentOn.add(state.socket);
    state.firstRequest ??= request;
    if (request.timer !== undefined) clearTimeout(request.timer);
    request.timer = setTimeout(() => {
      if (sharedRequestIsPending(request)) {
        request.sentOn.delete(state.socket);
        startSharedConnection();
      }
    }, CONSOLE_SOCKET_STAGGER_MS);
  } catch {
    closeSharedSocket(state);
    scheduleSharedConnection();
  }
};

const sendPendingOnSharedChannel = (): void => {
  if (sharedSendChannel === undefined) return;
  for (const request of [...sharedRequests])
    sendSharedRequest(request, sharedSendChannel);
};

const handleSharedSocketClose = (state: SharedSocketState): void => {
  if (state.closed) return;
  closeSharedSocket(state);
  scheduleSharedConnection();
};

const startSharedConnection = (): void => {
  if (
    sharedConnecting !== undefined ||
    !sharedSocketIsVisible() ||
    !sharedHasPendingRequest() ||
    typeof WebSocket === 'undefined'
  )
    return;
  if (sharedStartGapMs() > 0) {
    scheduleSharedConnection();
    return;
  }
  let socket: WebSocket;
  try {
    const url = new URL('/api/operations/ws', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(url.toString());
  } catch {
    scheduleSharedConnection();
    return;
  }
  const state: SharedSocketState = {
    socket,
    open: false,
    closed: false,
    createdAt: Date.now(),
  };
  sharedLastConnectionStartedAt = state.createdAt;
  sharedSockets.add(state);
  sharedConnecting = state;
  state.openTimer = setTimeout(() => {
    if (!state.open && !state.closed) {
      closeSharedSocket(state);
      scheduleSharedConnection();
    }
  }, CONSOLE_SOCKET_OPEN_TIMEOUT_MS);
  socket.onopen = () => {
    clearTimeout(state.openTimer);
    if (state.closed) return;
    state.open = true;
    if (sharedConnecting === state) sharedConnecting = undefined;
    sharedSendChannel = state;
    sendPendingOnSharedChannel();
  };
  socket.onmessage = (event) => {
    try {
      const value: unknown = JSON.parse(String(event.data));
      if (
        typeof value !== 'object' ||
        value === null ||
        typeof (value as { statusCode?: unknown }).statusCode !== 'number' ||
        !('payload' in value)
      )
        return;
      const requestId =
        typeof (value as { requestId?: unknown }).requestId === 'string'
          ? String((value as { requestId?: unknown }).requestId)
          : undefined;
      const request = sharedRequestForReply(state, requestId);
      if (request !== undefined)
        finishSharedRequest(request, {
          statusCode: Number((value as Record<string, unknown>).statusCode),
          payload: (value as Record<string, unknown>).payload,
        });
    } catch {
      return;
    }
  };
  socket.onerror = () => {
    if (!state.closed) socket.close();
  };
  socket.onclose = () => handleSharedSocketClose(state);
};

const onSharedVisibilityChange = (): void => {
  if (sharedSocketIsVisible()) {
    sendPendingOnSharedChannel();
    startSharedConnection();
  }
};

if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', onSharedVisibilityChange);

export const sendConsoleOperationOverSharedSocket = (input: {
  apiPath: string;
  body: Record<string, unknown>;
  predecessorActionId?: string;
  signal?: AbortSignal;
}): Promise<ConsoleSocketReply> =>
  new Promise((resolve, reject) => {
    if (typeof WebSocket === 'undefined' || input.signal?.aborted === true) {
      reject(new ConsoleNetworkError('WebSocket unavailable or aborted'));
      return;
    }
    const requestId = `console-operation-${Date.now()}-${sharedRequestSequence++}`;
    const request: SharedSocketRequest = {
      requestId,
      envelope: {
        requestId,
        apiPath: input.apiPath,
        body: input.body,
        ...(input.predecessorActionId === undefined
          ? {}
          : { predecessorActionId: input.predecessorActionId }),
      },
      resolve,
      reject,
      signal: input.signal,
      sentOn: new Set(),
      answered: false,
      abort: () => finishSharedRequest(request),
    };
    sharedRequests.push(request);
    input.signal?.addEventListener('abort', request.abort, { once: true });
    if (sharedSendChannel !== undefined && sharedSocketIsVisible())
      sendSharedRequest(request, sharedSendChannel);
    else startSharedConnection();
  });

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
  void sendConsoleOperationOverSharedSocket({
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
