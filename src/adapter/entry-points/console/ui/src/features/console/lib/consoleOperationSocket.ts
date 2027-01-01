import { ConsoleNetworkError } from './consoleApi';

export const CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS = 2000;
export const CONSOLE_SOCKET_RETRY_DELAY_MS = 500;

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
    const timer = setTimeout(abort, CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS);
    input.signal?.addEventListener('abort', abort, { once: true });
    socket.onopen = () => {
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
