export const CONSOLE_STATUS_CHANGE_PATH = '/api/statuschange';

export const parseStatusChangeUrls = (body: unknown): string[] | null => {
  if (typeof body !== 'object' || body === null || !('urls' in body))
    return null;
  const urls = body.urls;
  if (!Array.isArray(urls) || urls.length < 1 || urls.length > 100) return null;
  return urls.every((url) => typeof url === 'string') ? urls : null;
};
