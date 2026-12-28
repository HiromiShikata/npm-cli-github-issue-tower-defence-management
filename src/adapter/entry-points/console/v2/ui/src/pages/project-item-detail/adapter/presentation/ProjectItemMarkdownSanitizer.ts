import DOMPurify from 'dompurify';

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
const SAFE_LINK_PATTERN = /^(https?:|mailto:)/i;
const SAFE_IMAGE_PATTERN = /^https?:/i;

const normalizeUrl = (value: string): string =>
  Array.from(value)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint > 0x20 && codePoint !== 0x7f;
    })
    .join('');

let hooksInstalled = false;

const installHooks = (): void => {
  if (hooksInstalled) {
    return;
  }
  hooksInstalled = true;
  DOMPurify.addHook('afterSanitizeAttributes', (element) => {
    const tagName = element.tagName.toLowerCase();
    if (tagName === 'a') {
      const href = element.getAttribute('href');
      const linkUrl = href === null ? null : normalizeUrl(href);
      if (
        linkUrl !== null &&
        SCHEME_PATTERN.test(linkUrl) &&
        !SAFE_LINK_PATTERN.test(linkUrl)
      ) {
        element.removeAttribute('href');
      }
      element.setAttribute('target', '_blank');
      element.setAttribute('rel', 'noopener noreferrer');
    }
    if (tagName === 'img') {
      const src = element.getAttribute('src');
      if (src !== null && !SAFE_IMAGE_PATTERN.test(normalizeUrl(src))) {
        element.removeAttribute('src');
      }
    }
  });
};

export const sanitizeProjectItemHtml = (html: string): string => {
  installHooks();
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ['style'],
    FORBID_ATTR: ['style'],
  });
};

export const sanitizeProjectItemSvg = (svg: string): string => {
  installHooks();
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['style'],
    ADD_ATTR: ['style'],
    FORBID_TAGS: ['script', 'foreignObject', 'a'],
  });
};
