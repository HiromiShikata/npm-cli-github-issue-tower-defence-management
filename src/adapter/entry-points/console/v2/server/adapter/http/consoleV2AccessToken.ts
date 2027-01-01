import { timingSafeEqual } from 'node:crypto';
import { sha256Hex } from '../../../../consoleAccessTokenReplacementRecord';
import type { ConsoleV2HttpRequest } from './consoleV2HttpRequest';

// Every non-empty token a request presents, in query, header, cookie order.
export const consoleV2AccessTokensPresented = (
  request: ConsoleV2HttpRequest,
): string[] => {
  const presentedTokens = request.url.searchParams
    .getAll('k')
    .filter((token) => token !== '');

  const headerToken = request.headers['x-pv-token'];
  if (headerToken !== undefined && headerToken !== '')
    presentedTokens.push(headerToken);

  const cookieHeader = request.headers.cookie;
  if (cookieHeader === undefined) return presentedTokens;
  for (const cookiePart of cookieHeader.split(';')) {
    const separatorIndex = cookiePart.indexOf('=');
    if (separatorIndex < 0) continue;
    const cookieName = cookiePart.slice(0, separatorIndex).trim();
    const cookieValue = cookiePart.slice(separatorIndex + 1).trim();
    if (cookieName === 'pv_token' && cookieValue !== '')
      presentedTokens.push(cookieValue);
  }
  return presentedTokens;
};

// The first presented token that is not revoked. A revoked token counts as
// absent, so a request that also carries a live token is judged by that token.
export const consoleV2AccessTokenPresented = (
  request: ConsoleV2HttpRequest,
  revokedSha256s: readonly string[] = [],
): string | null =>
  consoleV2AccessTokensPresented(request).find(
    (token) => !revokedSha256s.includes(sha256Hex(token)),
  ) ?? null;

export const consoleV2AccessTokenMatches = (
  expectedToken: string,
  presentedToken: string | null,
): boolean => {
  if (expectedToken === '' || presentedToken === null || presentedToken === '')
    return false;
  const expectedBytes = Buffer.from(expectedToken);
  const presentedBytes = Buffer.from(presentedToken);
  if (expectedBytes.length !== presentedBytes.length) return false;
  return timingSafeEqual(expectedBytes, presentedBytes);
};
