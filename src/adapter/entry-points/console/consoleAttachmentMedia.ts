import { isAllowedImageUrl, parseAllowedImageUrl } from './consoleImageProxy';

export type AttachmentKind = 'image' | 'video' | 'other';

export const attachmentKindFromContentType = (
  contentType: string | null,
): AttachmentKind => {
  const mediaType = contentType?.split(';', 1)[0].trim().toLowerCase();
  if (mediaType?.startsWith('video/')) return 'video';
  if (mediaType?.startsWith('image/')) return 'image';
  return 'other';
};

export const ATTACHMENT_KIND_REQUEST_PATH = '/api/attachment-kind';
export const ATTACHMENT_MEDIA_REQUEST_PATH = '/api/media';

export type AttachmentProbe = (
  url: string,
  headers: Record<string, string>,
) => Promise<{
  status: number;
  location: string | null;
  contentType: string | null;
}>;

const defaultAttachmentProbe: AttachmentProbe = async (url, headers) => {
  const validated = parseAllowedImageUrl(url);
  if (validated === null) {
    throw new Error('url not in allowed domain');
  }
  const safeUrl = `https://${validated.host}${validated.pathname}${validated.search}`;
  const response = await fetch(safeUrl, { headers, redirect: 'manual' });
  const result = {
    status: response.status,
    location: response.headers.get('location'),
    contentType: response.headers.get('content-type'),
  };
  await response.body?.cancel();
  return result;
};

const videoExtensions = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv']);
const imageExtensions = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
]);

const attachmentKindFromLocation = (location: string): AttachmentKind => {
  const parsedLocation = new URL(location);
  const contentType = parsedLocation.searchParams.get('response-content-type');
  if (contentType !== null) return attachmentKindFromContentType(contentType);
  const lastDotIndex = parsedLocation.pathname.lastIndexOf('.');
  if (lastDotIndex === -1) return 'other';
  const extension = parsedLocation.pathname.slice(lastDotIndex).toLowerCase();
  if (videoExtensions.has(extension)) return 'video';
  if (imageExtensions.has(extension)) return 'image';
  return 'other';
};

export const fetchAttachmentKind = async (
  url: string,
  githubToken: string,
  probe: AttachmentProbe = defaultAttachmentProbe,
): Promise<
  | { ok: true; kind: AttachmentKind }
  | { ok: false; statusCode: number; error: string }
> => {
  if (!isAllowedImageUrl(url)) {
    return { ok: false, statusCode: 400, error: 'url not in allowed domain' };
  }
  const allowedUrl = parseAllowedImageUrl(url);
  if (allowedUrl === null) {
    return { ok: false, statusCode: 400, error: 'url not in allowed domain' };
  }
  try {
    const result = await probe(allowedUrl.toString(), {
      Authorization: `token ${githubToken}`,
    });
    if (
      result.status >= 300 &&
      result.status < 400 &&
      result.location !== null
    ) {
      return { ok: true, kind: attachmentKindFromLocation(result.location) };
    }
    if (result.status >= 200 && result.status < 300) {
      return {
        ok: true,
        kind: attachmentKindFromContentType(result.contentType),
      };
    }
    return { ok: false, statusCode: 502, error: `upstream ${result.status}` };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, statusCode: 502, error: `proxy error: ${detail}` };
  }
};
