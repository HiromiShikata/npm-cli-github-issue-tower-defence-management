import { describe, expect, it } from 'vitest';
import {
  consoleAttachmentMediaUrl,
  imageSourceOf,
  isProxyableGitHubUrl,
  localAttachmentUrlOf,
} from './ProjectItemMediaSource';

const itemUrl = 'https://github.com/owner/repo/issues/1';

describe('isProxyableGitHubUrl', () => {
  it('accepts the GitHub attachment and content hosts over https only', () => {
    const cases: Array<{ url: string; expected: boolean }> = [
      { url: 'https://github.com/user-attachments/assets/a1', expected: true },
      { url: 'https://github.com/owner/repo/assets/1/abc', expected: true },
      {
        url: 'https://user-images.githubusercontent.com/1/a.png',
        expected: true,
      },
      { url: 'https://github.com/owner/repo/blob/main/a.md', expected: false },
      { url: 'https://example.com/a.png', expected: false },
      {
        url: 'http://user-images.githubusercontent.com/1/a.png',
        expected: false,
      },
      { url: 'https://a.example.com.evil/x', expected: false },
      {
        url: 'https://user.images.githubusercontent.com/1/a.png',
        expected: true,
      },
    ];
    for (const { url, expected } of cases) {
      expect(isProxyableGitHubUrl(url)).toBe(expected);
    }
  });
});

describe('imageSourceOf', () => {
  it('routes GitHub images through the server and keeps safe device images local', () => {
    const cases: Array<{ target: string; expected: string | null }> = [
      {
        target: 'https://github.com/user-attachments/assets/a1',
        expected: `/v2/api/img?url=${encodeURIComponent('https://github.com/user-attachments/assets/a1')}&itemUrl=${encodeURIComponent(itemUrl)}`,
      },
      {
        target: 'data:image/png;base64,AAAA',
        expected: 'data:image/png;base64,AAAA',
      },
      { target: '/v2/stored-image.png', expected: '/v2/stored-image.png' },
      {
        target: 'server-attachment:0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b',
        expected:
          '/v2/api/attachment-local?id=0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b',
      },
      { target: 'https://example.com/a.png', expected: null },
      { target: 'javascript:alert(1)', expected: null },
    ];
    for (const { target, expected } of cases) {
      expect(imageSourceOf(target, itemUrl)).toBe(expected);
    }
    expect(
      imageSourceOf('https://github.com/user-attachments/assets/a1', null),
    ).toBeNull();
  });
});

describe('localAttachmentUrlOf and consoleAttachmentMediaUrl', () => {
  it('builds the local attachment and media routes', () => {
    expect(localAttachmentUrlOf('server-attachment:ab-12')).toBe(
      '/v2/api/attachment-local?id=ab-12',
    );
    expect(localAttachmentUrlOf('https://example.com')).toBeNull();
    expect(
      consoleAttachmentMediaUrl(
        'https://github.com/user-attachments/assets/v1',
        itemUrl,
      ),
    ).toBe(
      `/v2/api/media?url=${encodeURIComponent('https://github.com/user-attachments/assets/v1')}&itemUrl=${encodeURIComponent(itemUrl)}`,
    );
  });
});
