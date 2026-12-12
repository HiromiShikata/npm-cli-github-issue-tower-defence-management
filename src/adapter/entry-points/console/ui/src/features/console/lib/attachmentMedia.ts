export type AttachmentKind = 'image' | 'video' | 'other';

export const BARE_GITHUB_ATTACHMENT_URL_PATTERN =
  /^https:\/\/github\.com\/user-attachments\/assets\/[A-Za-z0-9_-]+$/;

export const collectBareAttachmentUrls = (markdown: string): string[] => {
  const found = new Set<string>();
  for (const line of markdown.split('\n')) {
    const url = line.trim();
    if (BARE_GITHUB_ATTACHMENT_URL_PATTERN.test(url)) found.add(url);
  }
  return [...found];
};

export const buildAttachmentKindUrl = (src: string, itemUrl: string): string =>
  `/api/attachment-kind?url=${encodeURIComponent(src)}&itemUrl=${encodeURIComponent(itemUrl)}`;

export const buildAttachmentMediaUrl = (src: string, itemUrl: string): string =>
  `/api/media?url=${encodeURIComponent(src)}&itemUrl=${encodeURIComponent(itemUrl)}`;
