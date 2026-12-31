export const CONSOLE_STATUS_CHANGE_PATH = '/api/statuschange';

export const parseStatusChangeUrls = (body: unknown): string[] | null => {
  if (typeof body !== 'object' || body === null || !('urls' in body))
    return null;
  const urls = body.urls;
  if (!Array.isArray(urls) || urls.length < 1 || urls.length > 100) return null;
  return urls.every((url) => typeof url === 'string') ? urls : null;
};

export const parseStatusChangeRequest = (
  body: unknown,
): { urls: string[]; itemIds: string[] } | null => {
  if (typeof body !== 'object' || body === null) return null;
  const urls: unknown = 'urls' in body ? body.urls : [];
  const itemIds: unknown = 'itemIds' in body ? body.itemIds : [];
  if (
    !Array.isArray(urls) ||
    !urls.every((url) => typeof url === 'string') ||
    !Array.isArray(itemIds) ||
    !itemIds.every((itemId) => typeof itemId === 'string') ||
    urls.length + itemIds.length < 1 ||
    urls.length + itemIds.length > 100
  )
    return null;
  return { urls, itemIds };
};
