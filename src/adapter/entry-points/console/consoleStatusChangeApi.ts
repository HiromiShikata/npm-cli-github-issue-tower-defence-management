export const CONSOLE_STATUS_CHANGE_PATH = '/api/statuschange';

export const parseStatusChangeUrls = (body: unknown): string[] | null => {
  if (typeof body !== 'object' || body === null || !('urls' in body))
    return null;
  const urls = body.urls;
  if (!Array.isArray(urls) || urls.length < 1 || urls.length > 100) return null;
  return urls.every((url) => typeof url === 'string') ? urls : null;
};

export type StatusChangeRequest =
  | { kind: 'urls'; urls: string[] }
  | { kind: 'items'; projectId: string; itemIds: string[] };

export const parseStatusChangeRequest = (
  body: unknown,
): StatusChangeRequest | null => {
  if (typeof body !== 'object' || body === null) return null;
  const hasUrls = 'urls' in body;
  const hasItems = 'projectId' in body || 'itemIds' in body;
  if (hasUrls && hasItems) return null;
  if (hasUrls) {
    const urls = parseStatusChangeUrls(body);
    return urls === null ? null : { kind: 'urls', urls };
  }
  if (!('projectId' in body) || !('itemIds' in body)) return null;
  const projectId = body.projectId;
  const itemIds = body.itemIds;
  if (typeof projectId !== 'string') return null;
  if (!Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > 100)
    return null;
  return itemIds.every((itemId) => typeof itemId === 'string')
    ? { kind: 'items', projectId, itemIds }
    : null;
};
