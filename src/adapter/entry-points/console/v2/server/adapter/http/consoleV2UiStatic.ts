import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';

const consoleV2ContentSecurityPolicy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const consoleV2ContentTypeOf = (filePath: string): string => {
  const extension = path.extname(filePath).toLowerCase();
  const contentTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
  };
  return contentTypes[extension] ?? 'application/octet-stream';
};

const consoleV2PathOf = (request: http.IncomingMessage): string | null => {
  try {
    return new URL(request.url ?? '/', 'http://localhost').pathname;
  } catch {
    return null;
  }
};

const consoleV2FilePathOf = (
  uiDistDir: string,
  requestPath: string,
): string | null => {
  let relativePath: string;
  try {
    relativePath = decodeURIComponent(requestPath.slice('/v2'.length));
  } catch {
    return null;
  }
  const rootPath = path.resolve(uiDistDir);
  const filePath = path.resolve(rootPath, `.${relativePath}`);
  if (filePath !== rootPath && !filePath.startsWith(`${rootPath}${path.sep}`))
    return null;
  return filePath;
};

const consoleV2ResponseHeadersOf = (
  filePath: string,
  isHtml: boolean,
): Record<string, string> => ({
  'content-type': consoleV2ContentTypeOf(filePath),
  'cache-control': filePath.split(path.sep).includes('assets')
    ? 'public, max-age=31536000, immutable'
    : 'no-cache',
  'x-content-type-options': 'nosniff',
  ...(isHtml
    ? { 'content-security-policy': consoleV2ContentSecurityPolicy }
    : {}),
});

const consoleV2SendText = (
  response: http.ServerResponse,
  statusCode: number,
  body: string,
): void => {
  response.writeHead(statusCode, {
    'content-type': 'text/plain; charset=utf-8',
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
};

export const createConsoleV2UiStaticListener =
  (input: {
    uiDistDir: string;
  }): ((
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ) => void) =>
  (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      consoleV2SendText(response, 405, 'Method Not Allowed');
      return;
    }
    const requestPath = consoleV2PathOf(request);
    if (requestPath === null || !requestPath.startsWith('/v2')) {
      consoleV2SendText(response, 404, 'Not Found');
      return;
    }
    const relativePath = requestPath.slice('/v2'.length);
    const isSpaEntry =
      relativePath === '' ||
      relativePath === '/' ||
      path.extname(relativePath.split('/').at(-1) ?? '') === '';
    const requestedFilePath = consoleV2FilePathOf(input.uiDistDir, requestPath);
    if (requestedFilePath === null) {
      consoleV2SendText(response, 404, 'Not Found');
      return;
    }
    const filePath = isSpaEntry
      ? path.resolve(input.uiDistDir, 'index.html')
      : requestedFilePath;
    let fileContents: Buffer;
    try {
      if (!fs.statSync(filePath).isFile()) throw new Error('not a file');
      fileContents = fs.readFileSync(filePath);
    } catch {
      consoleV2SendText(response, 404, 'Not Found');
      return;
    }
    const isHtml = path.extname(filePath).toLowerCase() === '.html';
    response.writeHead(200, consoleV2ResponseHeadersOf(filePath, isHtml));
    response.end(request.method === 'HEAD' ? undefined : fileContents);
  };
