import DOMPurify from 'dompurify';
import { nameToEmoji } from 'gemoji';
import { marked, type Tokens } from 'marked';
import { markedEmoji } from 'marked-emoji';
import type { ConsoleRepoContext } from '../logic/references';
import {
  type AttachmentKind,
  BARE_GITHUB_ATTACHMENT_URL_PATTERN,
  buildAttachmentMediaUrl,
} from './attachmentMedia';
import { replaceBlockedMediaWithLinks } from './imageProxy';

export type { ConsoleRepoContext } from '../logic/references';

type IssueReferenceToken = Tokens.Generic & {
  type: 'consoleIssueReference';
  raw: string;
  href: string;
  label: string;
};

const SAME_REPOSITORY_REFERENCE_PATTERN = /^#(\d+)\b/;
const CROSS_REPOSITORY_REFERENCE_PATTERN = /^([\w.-]+)\/([\w.-]+)#(\d+)\b/;
const REFERENCE_PRECEDING_CHARACTER_PATTERN = /[\w/:@-]/;

const isReferenceWordCharacter = (character: string): boolean =>
  (character >= '0' && character <= '9') ||
  (character >= 'A' && character <= 'Z') ||
  (character >= 'a' && character <= 'z') ||
  character === '_' ||
  character === '.' ||
  character === '-';

const escapeRegularExpression = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let activeRepoContext: ConsoleRepoContext | null = null;

const issuesUrl = (owner: string, repo: string, numberText: string): string =>
  `https://github.com/${owner}/${repo}/issues/${numberText}`;

const isReferenceBoundary = (source: string, index: number): boolean =>
  index === 0 || !REFERENCE_PRECEDING_CHARACTER_PATTERN.test(source[index - 1]);

const referenceStartIndex = (source: string): number | undefined => {
  let position = 0;
  while (position < source.length) {
    let hashIndex = source.indexOf('#', position);
    while (
      hashIndex !== -1 &&
      (hashIndex + 1 >= source.length ||
        source.charCodeAt(hashIndex + 1) < 48 ||
        source.charCodeAt(hashIndex + 1) > 57)
    ) {
      hashIndex = source.indexOf('#', hashIndex + 1);
    }
    if (hashIndex === -1) {
      return undefined;
    }
    let start = hashIndex;
    let repositoryStart = hashIndex;
    while (
      repositoryStart > position &&
      isReferenceWordCharacter(source[repositoryStart - 1])
    ) {
      repositoryStart -= 1;
    }
    if (
      repositoryStart < hashIndex &&
      repositoryStart - 1 >= position &&
      source[repositoryStart - 1] === '/'
    ) {
      let ownerStart = repositoryStart - 1;
      while (
        ownerStart > position &&
        isReferenceWordCharacter(source[ownerStart - 1])
      ) {
        ownerStart -= 1;
      }
      if (ownerStart < repositoryStart - 1) {
        start = ownerStart;
      }
    }
    if (isReferenceBoundary(source, start)) {
      return start;
    }
    position = hashIndex + 2;
  }
  return undefined;
};

const matchIssueReference = (
  source: string,
): IssueReferenceToken | undefined => {
  const crossRepositoryMatch = CROSS_REPOSITORY_REFERENCE_PATTERN.exec(source);
  if (crossRepositoryMatch !== null) {
    return {
      type: 'consoleIssueReference',
      raw: crossRepositoryMatch[0],
      href: issuesUrl(
        crossRepositoryMatch[1],
        crossRepositoryMatch[2],
        crossRepositoryMatch[3],
      ),
      label: crossRepositoryMatch[0],
    };
  }
  if (activeRepoContext === null) {
    return undefined;
  }
  const sameRepositoryMatch = SAME_REPOSITORY_REFERENCE_PATTERN.exec(source);
  if (sameRepositoryMatch === null) {
    return undefined;
  }
  return {
    type: 'consoleIssueReference',
    raw: sameRepositoryMatch[0],
    href: issuesUrl(
      activeRepoContext.owner,
      activeRepoContext.repo,
      sameRepositoryMatch[1],
    ),
    label: sameRepositoryMatch[0],
  };
};

marked.use(
  markedEmoji({
    emojis: nameToEmoji,
    renderer: (token) => token.emoji,
  }),
);

marked.use({
  extensions: [
    {
      name: 'consoleIssueReference',
      level: 'inline',
      start(src: string) {
        return referenceStartIndex(src);
      },
      tokenizer(src: string): IssueReferenceToken | undefined {
        return matchIssueReference(src);
      },
      renderer(token: Tokens.Generic): string {
        const reference = token as IssueReferenceToken;
        return `<a href="${reference.href}">${reference.label}</a>`;
      },
    },
  ],
});

const withLinksOpeningInNewTab = (html: string): string => {
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const anchor of Array.from(template.content.querySelectorAll('a'))) {
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer');
  }
  return template.innerHTML;
};

const withCheckboxIndexes = (
  html: string,
  checkboxIndexOffset: number,
): string => {
  const template = document.createElement('template');
  template.innerHTML = html;
  const checkboxes = Array.from(
    template.content.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    ),
  );
  checkboxes.forEach((checkbox, index) => {
    checkbox.setAttribute(
      'data-checkbox-index',
      String(checkboxIndexOffset + index),
    );
  });
  return template.innerHTML;
};

const DIFF_LINE_ADDED_CLASS = 'console-markdown-diff-line-added';
const DIFF_LINE_REMOVED_CLASS = 'console-markdown-diff-line-removed';

// Wraps the lines of a ```diff block in spans so that removed and added lines
// get the pull request diff colours. The text of each line, including the
// line breaks, is kept as-is so that the copied text and the text content do
// not change.
const withDiffLineHighlights = (html: string): string => {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content
    .querySelectorAll<HTMLElement>('pre > code.language-diff')
    .forEach((codeElement) => {
      const lines = (codeElement.textContent ?? '').split('\n');
      const nodes: Node[] = [];
      lines.forEach((line, index) => {
        const text = index === lines.length - 1 ? line : `${line}\n`;
        if (text === '') return;
        const className = line.startsWith('+')
          ? DIFF_LINE_ADDED_CLASS
          : line.startsWith('-')
            ? DIFF_LINE_REMOVED_CLASS
            : null;
        if (className === null) {
          nodes.push(document.createTextNode(text));
          return;
        }
        const span = document.createElement('span');
        span.className = className;
        span.textContent = text;
        nodes.push(span);
      });
      codeElement.replaceChildren(...nodes);
    });
  return template.innerHTML;
};

const replaceServerAttachmentUrls = (html: string): string => {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content
    .querySelectorAll<HTMLElement>('[src], [href]')
    .forEach((element) => {
      for (const attributeName of ['src', 'href']) {
        const value = element.getAttribute(attributeName);
        const match = value?.match(/^server-attachment:([0-9a-f-]+)$/i);
        if (match !== null && match !== undefined) {
          element.setAttribute(
            attributeName,
            `/api/attachment-local?id=${encodeURIComponent(match[1])}`,
          );
        }
      }
    });
  return template.innerHTML;
};

export const renderMarkdownToSafeHtml = (
  source: string,
  repoContext?: ConsoleRepoContext,
  checkboxIndexOffset = 0,
  attachmentMedia?: {
    itemUrl: string;
    kinds: ReadonlyMap<string, AttachmentKind>;
  },
): string => {
  const trimmed = source.trim();
  if (trimmed === '') {
    return '';
  }
  activeRepoContext = repoContext ?? null;
  marked.setOptions({ gfm: true, breaks: true });
  try {
    const parsed = marked.parse(source, { async: false });
    const rawHtml = typeof parsed === 'string' ? parsed : '';
    const sanitizedHtml = withDiffLineHighlights(
      DOMPurify.sanitize(replaceServerAttachmentUrls(rawHtml), {
        FORBID_TAGS: ['style'],
        FORBID_ATTR: ['style'],
      }),
    );
    const mediaHtml =
      attachmentMedia === undefined
        ? sanitizedHtml
        : (() => {
            const template = document.createElement('template');
            template.innerHTML = sanitizedHtml;
            const mediaUrlByMarker = new Map<string, string>();
            let markerIndex = 0;
            template.content
              .querySelectorAll<HTMLAnchorElement>('a[href]')
              .forEach((anchor) => {
                const href = anchor.getAttribute('href') ?? '';
                const paragraph = anchor.parentElement;
                if (
                  !BARE_GITHUB_ATTACHMENT_URL_PATTERN.test(href) ||
                  anchor.textContent !== href ||
                  paragraph?.tagName !== 'P' ||
                  paragraph.children.length !== 1 ||
                  paragraph.textContent?.trim() !== href ||
                  attachmentMedia.kinds.get(href) !== 'video'
                )
                  return;
                const marker = `console-attachment-video-${markerIndex++}`;
                const placeholder = document.createElement('span');
                placeholder.setAttribute(
                  'data-console-attachment-video',
                  marker,
                );
                mediaUrlByMarker.set(
                  marker,
                  buildAttachmentMediaUrl(href, attachmentMedia.itemUrl),
                );
                anchor.replaceWith(placeholder);
              });
            let serializedHtml = template.innerHTML;
            mediaUrlByMarker.forEach((mediaUrl, mediaMarker) => {
              const placeholder = `<span data-console-attachment-video="${mediaMarker}"></span>`;
              serializedHtml = serializedHtml.replace(
                placeholder,
                `<video data-console-attachment-video="${mediaMarker}" controls preload="metadata" src="${mediaUrl}"></video>`,
              );
            });
            return serializedHtml;
          })();
    let renderedHtml = withCheckboxIndexes(
      withLinksOpeningInNewTab(replaceBlockedMediaWithLinks(mediaHtml)),
      checkboxIndexOffset,
    );
    if (attachmentMedia !== undefined) {
      attachmentMedia.kinds.forEach((kind, href) => {
        if (kind !== 'video') return;
        const mediaUrl = buildAttachmentMediaUrl(href, attachmentMedia.itemUrl);
        const markerPattern = new RegExp(
          `<video[^>]*data-console-attachment-video="[^"]+"[^>]*src="${escapeRegularExpression(mediaUrl).replaceAll('&', '&amp;')}"[^>]*><\\/video>`,
          'g',
        );
        renderedHtml = renderedHtml.replace(
          markerPattern,
          `<video controls preload="metadata" src="${mediaUrl}"></video>`,
        );
      });
    }
    return renderedHtml;
  } finally {
    activeRepoContext = null;
  }
};

export type ConsoleMarkdownSegment =
  | { kind: 'markdown'; key: string; source: string }
  | { kind: 'mermaid'; key: string; code: string };

const MERMAID_FENCE = /^```mermaid[^\n]*\n([\s\S]*?)\n```$/;

const isMermaidFenceOpen = (line: string): boolean =>
  /^```mermaid\s*$/.test(line.trim());

const codeFenceDelimiterOf = (
  line: string,
): { character: '`' | '~'; length: number } | null => {
  const match = line.trim().match(/^(`{3,}|~{3,})/);
  if (match === null || match[1] === undefined) return null;
  return { character: match[1][0] as '`' | '~', length: match[1].length };
};

const isFenceClose = (
  line: string,
  delimiter: { character: '`' | '~'; length: number },
): boolean => {
  const trimmed = line.trim();
  const match = trimmed.match(/^(`{3,}|~{3,})\s*$/);
  return (
    match !== null &&
    match[1]?.[0] === delimiter.character &&
    match[1].length >= delimiter.length
  );
};

export const splitMarkdownSegments = (
  source: string,
): ConsoleMarkdownSegment[] => {
  const lines = source.split('\n');
  const segments: ConsoleMarkdownSegment[] = [];
  let markdownBuffer: string[] = [];
  let mermaidBuffer: string[] | null = null;
  let codeFenceDelimiter: { character: '`' | '~'; length: number } | null =
    null;
  let sequence = 0;

  const flushMarkdown = (): void => {
    if (markdownBuffer.length > 0) {
      segments.push({
        kind: 'markdown',
        key: `markdown:${sequence}`,
        source: markdownBuffer.join('\n'),
      });
      sequence += 1;
      markdownBuffer = [];
    }
  };

  for (const line of lines) {
    if (codeFenceDelimiter !== null) {
      markdownBuffer.push(line);
      if (isFenceClose(line, codeFenceDelimiter)) {
        codeFenceDelimiter = null;
      }
      continue;
    }
    if (mermaidBuffer === null && isMermaidFenceOpen(line)) {
      flushMarkdown();
      mermaidBuffer = [];
      continue;
    }
    if (mermaidBuffer !== null) {
      if (isFenceClose(line, { character: '`', length: 3 })) {
        segments.push({
          kind: 'mermaid',
          key: `mermaid:${sequence}`,
          code: mermaidBuffer.join('\n'),
        });
        sequence += 1;
        mermaidBuffer = null;
        continue;
      }
      mermaidBuffer.push(line);
      continue;
    }
    const delimiter = codeFenceDelimiterOf(line);
    if (delimiter !== null && !isMermaidFenceOpen(line)) {
      markdownBuffer.push(line);
      codeFenceDelimiter = delimiter;
      continue;
    }
    markdownBuffer.push(line);
  }

  if (mermaidBuffer !== null) {
    markdownBuffer.push('```mermaid', ...mermaidBuffer);
  }
  flushMarkdown();
  return segments;
};

export const hasMermaidFence = (source: string): boolean =>
  /```mermaid\s*\n/.test(source) || MERMAID_FENCE.test(source.trim());

const MARKDOWN_RENDERER_WARMUP_SOURCE =
  'https://github.com/user-attachments/assets/console-markdown-warmup\n\n![warmup](<https://github.com/user-attachments/assets/console-markdown-warmup-image>) [warmup](https://github.com/o/r/issues/1)';

if (
  typeof window !== 'undefined' &&
  !window.location.hash.startsWith('#item/')
) {
  setTimeout(() => {
    renderMarkdownToSafeHtml(
      MARKDOWN_RENDERER_WARMUP_SOURCE,
      { owner: 'o', repo: 'r' },
      0,
      {
        itemUrl: 'https://github.com/o/r/issues/1',
        kinds: new Map([
          [
            'https://github.com/user-attachments/assets/console-markdown-warmup',
            'video',
          ],
        ]),
      },
    );
  }, 0);
}
