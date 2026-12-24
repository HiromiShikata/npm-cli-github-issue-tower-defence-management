import { timingSafeEqual } from 'node:crypto';
import type { ConsoleV2HttpRequest } from './consoleV2HttpRequest';

export const consoleV2AccessTokenPresented = (
  request: ConsoleV2HttpRequest,
): string | null => {
  const queryTokens = request.url.searchParams.getAll('k');
  const queryToken = queryTokens.find((token) => token !== '');
  if (queryToken !== undefined) return queryToken;

  const headerToken = request.headers['x-pv-token'];
  if (headerToken !== undefined && headerToken !== '') return headerToken;

  const cookieHeader = request.headers.cookie;
  if (cookieHeader === undefined) return null;
  for (const cookiePart of cookieHeader.split(';')) {
    const separatorIndex = cookiePart.indexOf('=');
    if (separatorIndex < 0) continue;
    const cookieName = cookiePart.slice(0, separatorIndex).trim();
    const cookieValue = cookiePart.slice(separatorIndex + 1).trim();
    if (cookieName === 'pv_token' && cookieValue !== '') return cookieValue;
  }
  return null;
};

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
