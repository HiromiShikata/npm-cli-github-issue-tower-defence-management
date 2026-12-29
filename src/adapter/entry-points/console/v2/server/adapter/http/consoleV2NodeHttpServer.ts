import http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { readBoundedRequestBody } from '../../../../../../http/boundedRequestBody';
import {
  isClientDisconnect,
  logClientDisconnect,
} from '../../../../../../http/clientDisconnect';
import {
  consoleV2AccessTokenMatches,
  consoleV2AccessTokenPresented,
} from './consoleV2AccessToken';
import type {
  ConsoleV2HttpRequest,
  ConsoleV2HttpResponse,
} from './consoleV2HttpRequest';

export const consoleV2WaitMilliseconds = (
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timeout = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    const abort = (): void => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      resolve();
    };
    signal.addEventListener('abort', abort, { once: true });
  });

export const handleConsoleV2NodeHttpRequest = async (
  input: {
    handle: (request: ConsoleV2HttpRequest) => Promise<ConsoleV2HttpResponse>;
    logError: (error: unknown) => void;
    accessToken: string;
    requestBodyMaxBytes?: number;
  },
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<void> => {
  const requestUrl = new URL(
    request.url ?? '/',
    `http://${request.headers.host ?? 'localhost'}`,
  );
  const headers: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(request.headers))
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  const consoleRequest: ConsoleV2HttpRequest = {
    method: request.method ?? 'GET',
    url: requestUrl,
    headers,
  };
  if (
    requestUrl.pathname.startsWith('/v2/api/') &&
    !consoleV2AccessTokenMatches(
      input.accessToken,
      consoleV2AccessTokenPresented(consoleRequest),
    )
  ) {
    response.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Unauthorized');
    return;
  }
  try {
    const requestBody = await readBoundedRequestBody(
      request,
      input.requestBodyMaxBytes,
    );
    if (!requestBody.ok) {
      response.writeHead(413, {
        'content-type': 'application/json; charset=utf-8',
        connection: 'close',
      });
      response.end(JSON.stringify({ error: 'request body is too large' }));
      return;
    }
    if (requestBody.raw.length > 0) consoleRequest.body = requestBody.raw;
    const result = await input.handle(consoleRequest);
    if (result.kind === 'json') {
      if (result.statusCode === 401 && result.body === 'Unauthorized') {
        response.writeHead(result.statusCode, {
          'content-type': 'text/plain; charset=utf-8',
        });
        response.end(result.body);
        return;
      }
      response.writeHead(result.statusCode, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify(result.body));
      return;
    }
    if (result.kind === 'text') {
      response.writeHead(result.statusCode, {
        'content-type': 'text/plain; charset=utf-8',
      });
      response.end(result.body);
      return;
    }
    if (result.kind === 'bytes') {
      response.writeHead(result.statusCode, result.headers);
      response.end(Buffer.from(result.body));
      return;
    }
    if (result.kind === 'stream') {
      response.writeHead(result.statusCode, result.headers);
      await pipeline(
        Readable.fromWeb(result.body as NodeWebReadableStream<Uint8Array>),
        response,
      );
      return;
    }
    const streamController = new AbortController();
    response.once('close', () => streamController.abort());
    response.writeHead(result.statusCode, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    response.flushHeaders();
    await result.start((chunk) => {
      if (!response.destroyed) response.write(chunk);
    }, streamController.signal);
    if (!response.destroyed) response.end();
  } catch (error) {
    if (isClientDisconnect(error, request)) {
      logClientDisconnect(error, request.url);
      return;
    }
    input.logError(error);
    if (!response.headersSent) {
      response.writeHead(500, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end('{"error":"internal"}');
    } else {
      response.destroy();
    }
  }
};

export const createConsoleV2NodeHttpServer = (input: {
  handle: (request: ConsoleV2HttpRequest) => Promise<ConsoleV2HttpResponse>;
  logError: (error: unknown) => void;
  accessToken: string;
  requestBodyMaxBytes?: number;
}): http.Server =>
  http.createServer((request, response) => {
    void handleConsoleV2NodeHttpRequest(input, request, response);
  });
