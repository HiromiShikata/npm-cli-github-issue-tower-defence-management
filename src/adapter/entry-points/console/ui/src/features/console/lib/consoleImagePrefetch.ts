import type { ConsoleTabSnapshot } from '../hooks/useConsoleTabData';
import type { ConsoleTabName } from '../logic/types';
import { CONSOLE_IMAGE_CACHE_NAME as IMAGE_CACHE_NAME } from './attachmentMedia';
import { CONSOLE_SERVER_REACHABLE_EVENT } from './consoleApi';
import {
  sendConsoleImageProtectionAdditionToServiceWorker,
  sendConsoleImageProtectionToServiceWorker,
} from './consoleImageProtection';
import { createDefaultImageUrlMemo } from './consoleImageUrlMemo';
import { fetchConsolePrefetch } from './consolePrefetchAbort';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';
import { buildImageProxyUrl, isProxyableImageUrl } from './imageProxy';

const referenceDefinitionPattern =
  /^ {0,3}\[[^\][\n]+\]:[ \t]*(?:<([^<>\n]*)>|(\S+))/gm;
const htmlImageStartPattern = /<img\s/gi;
const destinationSuffixBeforeCloseParenthesisPattern =
  /[ \t]*(?:\r?\n[ \t]*)?(?:(?:"(?:\\[!-/:-@[-`{-~]|\\(?![!-/:-@[-`{-~])|[^"\\\n]|\n(?![ \t\r]*\n))*"|'(?:\\[!-/:-@[-`{-~]|\\(?![!-/:-@[-`{-~])|[^'\\\n]|\n(?![ \t\r]*\n))*'|\((?:\\[!-/:-@[-`{-~]|\\(?![!-/:-@[-`{-~])|[^()\\\n]|\n(?![ \t\r]*\n))*\))[ \t]*(?:\r?\n[ \t]*)?)?/y;
const htmlImageSourcePattern =
  /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const PROTECTED_IMAGES_REPORT_DEBOUNCE_MS = 1500;
const PROTECTED_IMAGES_REPORT_MAX_WAIT_MS = 3000;
const IMAGE_NETWORK_RETRY_BASE_MS = 1000;
const IMAGE_NETWORK_RETRY_MAX_MS = 8000;
const IMAGE_NETWORK_FAILURE_LIMIT = 10;
const RECONNECT_RETRY_LIMIT = 3;

class ConsoleImageNetworkError extends Error {
  constructor(cause: unknown) {
    super('Console image request failed because the server is unreachable');
    this.name = 'ConsoleImageNetworkError';
    this.cause = cause;
  }
}

const sameSet = (left: Set<string>, right: Set<string>): boolean => {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
};

const isWhitespaceCharacter = (character: string): boolean => {
  const code = character.charCodeAt(0);
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
};

const hasHtmlImageSourceName = (
  markdown: string,
  start: number,
  end: number,
): boolean => {
  for (let index = start; index + 2 < end; index += 1) {
    if (
      (markdown.charCodeAt(index) | 0x20) === 0x73 &&
      (markdown.charCodeAt(index + 1) | 0x20) === 0x72 &&
      (markdown.charCodeAt(index + 2) | 0x20) === 0x63
    ) {
      return true;
    }
  }
  return false;
};

type ImageUrlCandidate = {
  index: number;
  end: number;
  raw: string;
  kind: 'markdown' | 'html';
};

let htmlReferenceDecoder: HTMLTextAreaElement | null = null;

const decodeHtmlReferences = (value: string): string => {
  if (!value.includes('&')) return value;
  htmlReferenceDecoder ??= document.createElement('textarea');
  htmlReferenceDecoder.innerHTML = value;
  return htmlReferenceDecoder.value;
};

type CodeRegion = {
  start: number;
  end: number;
};

const htmlImageTagEndIndex = (
  markdown: string,
  startIndex: number,
): number | null => {
  if (markdown.slice(startIndex, startIndex + 4).toLowerCase() !== '<img')
    return null;
  if (!isWhitespaceCharacter(markdown.charAt(startIndex + 4))) return null;
  let quote: string | null = null;
  let previousNonSpaceCharacter = '';
  for (
    let characterIndex = startIndex + 4;
    characterIndex < markdown.length;
    characterIndex += 1
  ) {
    const character = markdown[characterIndex];
    if (quote !== null) {
      if (character === quote) {
        quote = null;
        previousNonSpaceCharacter = character;
      }
      continue;
    }
    if (
      (character === '"' || character === "'") &&
      previousNonSpaceCharacter === '='
    ) {
      quote = character;
    } else if (character === '<') {
      return null;
    } else if (character === '>') {
      return characterIndex;
    }
    if (!isWhitespaceCharacter(character))
      previousNonSpaceCharacter = character;
  }
  return null;
};

const CODE_REGION_CACHE_LIMIT = 64;
const codeRegionCache = new Map<string, CodeRegion[]>();

const codeRegionsFromMarkdown = (markdown: string): CodeRegion[] => {
  const cached = codeRegionCache.get(markdown);
  if (cached !== undefined) return cached;
  if (!markdown.includes('`') && !markdown.includes('\n')) {
    if (codeRegionCache.size >= CODE_REGION_CACHE_LIMIT) {
      const oldest = codeRegionCache.keys().next().value;
      if (oldest !== undefined) codeRegionCache.delete(oldest);
    }
    const regions: CodeRegion[] = [];
    codeRegionCache.set(markdown, regions);
    return regions;
  }
  const fencedRegions: CodeRegion[] = [];
  let lineStart = 0;
  let openFence: { character: string; length: number; start: number } | null =
    null;
  while (lineStart < markdown.length) {
    let lineEnd = markdown.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = markdown.length;
    const lineContentEnd =
      lineEnd > lineStart && markdown[lineEnd - 1] === '\r'
        ? lineEnd - 1
        : lineEnd;
    let indentation = 0;
    while (
      indentation < 3 &&
      lineStart + indentation < lineContentEnd &&
      markdown[lineStart + indentation] === ' '
    ) {
      indentation += 1;
    }
    let fenceLength = 0;
    const fenceCharacter = markdown[lineStart + indentation];
    if (fenceCharacter === '`' || fenceCharacter === '~') {
      while (
        lineStart + indentation + fenceLength < lineContentEnd &&
        markdown[lineStart + indentation + fenceLength] === fenceCharacter
      ) {
        fenceLength += 1;
      }
    }
    const lineAfterFence = lineStart + indentation + fenceLength;
    if (openFence === null) {
      if (
        fenceLength >= 3 &&
        (fenceCharacter !== '`' ||
          !markdown.slice(lineAfterFence, lineContentEnd).includes('`'))
      ) {
        openFence = {
          character: fenceCharacter,
          length: fenceLength,
          start: lineStart,
        };
      }
    } else if (
      indentation <= 3 &&
      fenceCharacter === openFence.character &&
      fenceLength >= openFence.length &&
      markdown.slice(lineAfterFence, lineContentEnd).trim() === ''
    ) {
      fencedRegions.push({
        start: openFence.start,
        end: lineEnd < markdown.length ? lineEnd + 1 : lineEnd,
      });
      openFence = null;
    }
    lineStart = lineEnd < markdown.length ? lineEnd + 1 : markdown.length;
  }
  if (openFence !== null) {
    fencedRegions.push({ start: openFence.start, end: markdown.length });
  }

  const spanRegions: CodeRegion[] = [];
  const pendingOpeners = new Map<number, number>();
  let regionIndex = 0;
  let activeLength: number | undefined;
  let activeStart = -1;
  let characterIndex = 0;
  while (characterIndex < markdown.length) {
    const fencedRegion = fencedRegions[regionIndex];
    if (fencedRegion !== undefined && characterIndex === fencedRegion.start) {
      activeLength = undefined;
      activeStart = -1;
      pendingOpeners.clear();
      characterIndex = fencedRegion.end;
      regionIndex += 1;
      continue;
    }
    if (activeLength === undefined && markdown[characterIndex] === '<') {
      const htmlImageTagEnd = htmlImageTagEndIndex(markdown, characterIndex);
      const nextFencedStart = fencedRegions[regionIndex]?.start;
      if (
        htmlImageTagEnd !== null &&
        (nextFencedStart === undefined || nextFencedStart > htmlImageTagEnd)
      ) {
        characterIndex = htmlImageTagEnd + 1;
        continue;
      }
    }
    if (markdown[characterIndex] !== '`') {
      characterIndex += 1;
      continue;
    }
    const runStart = characterIndex;
    while (
      characterIndex < markdown.length &&
      markdown[characterIndex] === '`'
    ) {
      characterIndex += 1;
    }
    const runLength = characterIndex - runStart;
    if (activeLength !== undefined) {
      if (runLength === activeLength) {
        spanRegions.push({ start: activeStart, end: characterIndex });
        pendingOpeners.delete(runLength);
        activeLength = undefined;
        activeStart = -1;
      }
      continue;
    }
    const pendingStart = pendingOpeners.get(runLength);
    if (pendingStart !== undefined) {
      spanRegions.push({ start: pendingStart, end: characterIndex });
      pendingOpeners.delete(runLength);
    } else {
      pendingOpeners.set(runLength, runStart);
      activeLength = runLength;
      activeStart = runStart;
    }
  }
  const regions = [...fencedRegions, ...spanRegions].sort(
    (left, right) => left.start - right.start,
  );
  if (codeRegionCache.size >= CODE_REGION_CACHE_LIMIT) {
    const oldest = codeRegionCache.keys().next().value;
    if (oldest !== undefined) codeRegionCache.delete(oldest);
  }
  codeRegionCache.set(markdown, regions);
  return regions;
};

const isDestinationEndBeforeClose = (
  markdown: string,
  destinationEnd: number,
): boolean => {
  destinationSuffixBeforeCloseParenthesisPattern.lastIndex = destinationEnd;
  const suffix = destinationSuffixBeforeCloseParenthesisPattern.exec(markdown);
  return suffix !== null && markdown[destinationEnd + suffix[0].length] === ')';
};

const encodeMarkdownImageUrl = (value: string): string =>
  /[^A-Za-z0-9;,:/?@&=+$#\-_.!~*'()%]/.test(value)
    ? encodeURI(value).replace(/%25/g, '%')
    : value;

const imageUrlCandidatesFromMarkdown = (
  markdown: string,
): ImageUrlCandidate[] => {
  const markdownCandidates: ImageUrlCandidate[] = [];
  const referenceCandidates: ImageUrlCandidate[] = [];
  const htmlCandidates: ImageUrlCandidate[] = [];
  const codeRegions = codeRegionsFromMarkdown(markdown);
  const openBrackets: number[] = [];
  let destinationIndexes:
    | {
        nextSpecial: Int32Array;
        nextSmaller: Int32Array;
        depthBefore: Int32Array;
      }
    | undefined;
  const getDestinationIndexes = () => {
    if (destinationIndexes !== undefined) return destinationIndexes;
    const nextSpecial = new Int32Array(markdown.length + 1);
    const depthBefore = new Int32Array(markdown.length + 1);
    const nextSmaller = new Int32Array(markdown.length + 1);
    let nextSpecialIndex = markdown.length;
    for (
      let characterIndex = markdown.length - 1;
      characterIndex >= 0;
      characterIndex -= 1
    ) {
      const character = markdown[characterIndex];
      if (
        isWhitespaceCharacter(character) ||
        character === '<' ||
        character === '>'
      ) {
        nextSpecialIndex = characterIndex;
      }
      nextSpecial[characterIndex] = nextSpecialIndex;
    }
    for (
      let characterIndex = 0;
      characterIndex < markdown.length;
      characterIndex += 1
    ) {
      depthBefore[characterIndex + 1] = depthBefore[characterIndex];
      if (markdown[characterIndex] === '(')
        depthBefore[characterIndex + 1] += 1;
      if (markdown[characterIndex] === ')')
        depthBefore[characterIndex + 1] -= 1;
    }
    const smallerDepthIndexes: number[] = [];
    for (
      let characterIndex = markdown.length;
      characterIndex >= 0;
      characterIndex -= 1
    ) {
      while (
        smallerDepthIndexes.length > 0 &&
        depthBefore[smallerDepthIndexes[smallerDepthIndexes.length - 1]] >=
          depthBefore[characterIndex]
      ) {
        smallerDepthIndexes.pop();
      }
      nextSmaller[characterIndex] =
        smallerDepthIndexes[smallerDepthIndexes.length - 1] ??
        markdown.length + 1;
      smallerDepthIndexes.push(characterIndex);
    }
    destinationIndexes = { nextSpecial, nextSmaller, depthBefore };
    return destinationIndexes;
  };
  let previousCharacterWasUnescapedExclamation = false;
  let codeRegionIndex = 0;
  for (
    let characterIndex = 0;
    characterIndex < markdown.length;
    characterIndex += 1
  ) {
    const codeRegion = codeRegions[codeRegionIndex];
    if (codeRegion !== undefined && characterIndex === codeRegion.start) {
      characterIndex = codeRegion.end - 1;
      codeRegionIndex += 1;
      previousCharacterWasUnescapedExclamation = false;
      continue;
    }
    const character = markdown[characterIndex];
    if (character === '\\') {
      characterIndex += 1;
      previousCharacterWasUnescapedExclamation = false;
      continue;
    }
    if (character === '[') {
      openBrackets.push(
        previousCharacterWasUnescapedExclamation
          ? characterIndex
          : -characterIndex - 1,
      );
      previousCharacterWasUnescapedExclamation = false;
      continue;
    }
    if (character === ']') {
      const openBracket = openBrackets.pop();
      if (
        openBracket !== undefined &&
        openBracket >= 0 &&
        markdown[characterIndex + 1] === '('
      ) {
        let destinationIndex = characterIndex + 2;
        while (/\s/.test(markdown[destinationIndex] ?? ''))
          destinationIndex += 1;
        if (
          markdown[destinationIndex] !== '<' &&
          markdown
            .slice(destinationIndex, destinationIndex + 8)
            .toLowerCase() !== 'https://'
        ) {
          previousCharacterWasUnescapedExclamation = false;
          continue;
        }
        let raw: string | undefined;
        let end = destinationIndex;
        if (markdown[destinationIndex] === '<') {
          if (
            markdown
              .slice(destinationIndex + 1, destinationIndex + 9)
              .toLowerCase() !== 'https://'
          ) {
            previousCharacterWasUnescapedExclamation = false;
            continue;
          }
          end = destinationIndex + 1;
          while (
            end < markdown.length &&
            markdown[end] !== '>' &&
            markdown[end] !== '<' &&
            markdown[end] !== '\n'
          ) {
            end += 1;
          }
          if (
            markdown[end] === '>' &&
            markdown
              .slice(destinationIndex + 1, destinationIndex + 9)
              .toLowerCase() === 'https://'
          ) {
            raw = markdown.slice(destinationIndex + 1, end);
          }
        } else if (destinationIndex < markdown.length) {
          const { nextSpecial, nextSmaller, depthBefore } =
            getDestinationIndexes();
          const unmatchedClose =
            nextSmaller[destinationIndex] <= markdown.length
              ? nextSmaller[destinationIndex] - 1
              : markdown.length;
          end = Math.min(nextSpecial[destinationIndex], unmatchedClose);
          if (
            depthBefore[end] === depthBefore[destinationIndex] &&
            isDestinationEndBeforeClose(markdown, end) &&
            markdown
              .slice(destinationIndex, destinationIndex + 8)
              .toLowerCase() === 'https://'
          ) {
            raw = markdown.slice(destinationIndex, end);
          }
        }
        if (raw !== undefined) {
          markdownCandidates.push({
            index: openBracket - 1,
            end: end + (markdown[end] === '>' ? 1 : 0),
            raw,
            kind: 'markdown',
          });
        }
      }
      previousCharacterWasUnescapedExclamation = false;
      continue;
    }
    previousCharacterWasUnescapedExclamation = character === '!';
  }
  if (markdown.includes(':')) {
    let referenceCodeRegionIndex = 0;
    for (const match of markdown.matchAll(referenceDefinitionPattern)) {
      const raw = match[1] ?? match[2];
      if (raw !== undefined && match.index !== undefined) {
        while (
          codeRegions[referenceCodeRegionIndex] !== undefined &&
          codeRegions[referenceCodeRegionIndex].end <= match.index
        ) {
          referenceCodeRegionIndex += 1;
        }
        if (
          codeRegions[referenceCodeRegionIndex] !== undefined &&
          codeRegions[referenceCodeRegionIndex].start <= match.index
        ) {
          continue;
        }
        referenceCandidates.push({
          index: match.index,
          end: match.index + match[0].length,
          raw,
          kind: 'markdown',
        });
      }
    }
  }
  let htmlCodeRegionIndex = 0;
  htmlImageStartPattern.lastIndex = 0;
  for (
    let startMatch = htmlImageStartPattern.exec(markdown);
    startMatch !== null;
    startMatch = htmlImageStartPattern.exec(markdown)
  ) {
    const startIndex = startMatch.index;
    while (
      codeRegions[htmlCodeRegionIndex] !== undefined &&
      codeRegions[htmlCodeRegionIndex].end <= startIndex
    ) {
      htmlCodeRegionIndex += 1;
    }
    if (
      codeRegions[htmlCodeRegionIndex] !== undefined &&
      codeRegions[htmlCodeRegionIndex].start <= startIndex
    ) {
      htmlImageStartPattern.lastIndex = codeRegions[htmlCodeRegionIndex].end;
      continue;
    }
    const attributesStartIndex = startIndex + 4;
    let quote: string | null = null;
    let previousNonSpaceCharacter = '';
    let tagEndIndex: number | null = null;
    let abortedAtIndex: number | null = null;
    let closingDoubleQuoteIndex = -1;
    let closingSingleQuoteIndex = -1;
    for (
      let characterIndex = attributesStartIndex;
      characterIndex < markdown.length;
      characterIndex += 1
    ) {
      if (
        codeRegions[htmlCodeRegionIndex] !== undefined &&
        codeRegions[htmlCodeRegionIndex].start <= characterIndex
      ) {
        htmlImageStartPattern.lastIndex = codeRegions[htmlCodeRegionIndex].end;
        abortedAtIndex = characterIndex;
        break;
      }
      const character = markdown[characterIndex];
      if (quote !== null) {
        let closingQuoteIndex =
          quote === '"' ? closingDoubleQuoteIndex : closingSingleQuoteIndex;
        if (closingQuoteIndex === -1 || closingQuoteIndex < characterIndex) {
          closingQuoteIndex = markdown.indexOf(quote, characterIndex);
          if (quote === '"') {
            closingDoubleQuoteIndex = closingQuoteIndex;
          } else {
            closingSingleQuoteIndex = closingQuoteIndex;
          }
        }
        if (closingQuoteIndex === -1) {
          htmlImageStartPattern.lastIndex = attributesStartIndex;
          break;
        }
        characterIndex = closingQuoteIndex;
        quote = null;
        previousNonSpaceCharacter = character;
        continue;
      }
      if (
        (character === '"' || character === "'") &&
        previousNonSpaceCharacter === '='
      ) {
        quote = character;
      } else if (character === '<') {
        abortedAtIndex = characterIndex;
        break;
      } else if (character === '>') {
        tagEndIndex = characterIndex;
        break;
      }
      if (!isWhitespaceCharacter(character))
        previousNonSpaceCharacter = character;
    }
    if (tagEndIndex !== null) {
      if (hasHtmlImageSourceName(markdown, attributesStartIndex, tagEndIndex)) {
        const attributes = markdown.slice(attributesStartIndex, tagEndIndex);
        const sourceMatch = htmlImageSourcePattern.exec(attributes);
        const raw = sourceMatch?.[1] ?? sourceMatch?.[2] ?? sourceMatch?.[3];
        if (raw !== undefined) {
          htmlCandidates.push({
            index: startIndex,
            end: tagEndIndex + 1,
            raw,
            kind: 'html',
          });
        }
      }
      htmlImageStartPattern.lastIndex = tagEndIndex + 1;
    } else if (abortedAtIndex !== null) {
      htmlImageStartPattern.lastIndex = abortedAtIndex;
    }
  }
  const candidates: ImageUrlCandidate[] = [];
  const candidateLists = [
    markdownCandidates,
    referenceCandidates,
    htmlCandidates,
  ];
  const candidateIndexes = [0, 0, 0];
  while (
    candidateIndexes.some(
      (candidateIndex, listIndex) =>
        candidateIndex < candidateLists[listIndex].length,
    )
  ) {
    let nextListIndex = -1;
    for (let listIndex = 0; listIndex < candidateLists.length; listIndex += 1) {
      const candidateIndex = candidateIndexes[listIndex];
      if (candidateIndex >= candidateLists[listIndex].length) continue;
      if (
        nextListIndex === -1 ||
        candidateLists[listIndex][candidateIndex].index <
          candidateLists[nextListIndex][candidateIndexes[nextListIndex]].index
      ) {
        nextListIndex = listIndex;
      }
    }
    if (nextListIndex === -1) break;
    candidates.push(
      candidateLists[nextListIndex][candidateIndexes[nextListIndex]],
    );
    candidateIndexes[nextListIndex] += 1;
  }
  let lastEnd = -1;
  return candidates.filter((candidate) => {
    if (candidate.index < lastEnd) return false;
    lastEnd = candidate.end;
    return true;
  });
};

export const buildBoardItemUrls = (
  snapshotsByProject: Record<
    string,
    Record<ConsoleTabName, ConsoleTabSnapshot | null>
  >,
): string[] => {
  const itemUrls = new Set<string>();
  for (const snapshots of Object.values(snapshotsByProject)) {
    for (const snapshot of Object.values(snapshots)) {
      if (snapshot === null) continue;
      for (const item of snapshot.items) {
        if (typeof item.url === 'string') itemUrls.add(item.url);
      }
      for (const story of snapshot.stories) {
        for (const item of story.items) {
          if (typeof item.url === 'string') itemUrls.add(item.url);
        }
      }
    }
  }
  return Array.from(itemUrls);
};

export type BoardImageGroup = {
  boardKey: string;
  itemUrls: string[];
};

export type BoardImageProtectionGroup = {
  boardKey: string;
  imageProxyUrls: string[];
  releasedImageProxyUrls: string[];
};

export const buildBoardImageGroups = (
  snapshotsByProject: Record<
    string,
    Record<ConsoleTabName, ConsoleTabSnapshot | null>
  >,
): BoardImageGroup[] =>
  Object.entries(snapshotsByProject).map(([boardKey, snapshots]) => ({
    boardKey,
    itemUrls: buildBoardItemUrls({ [boardKey]: snapshots }),
  }));

const extractProxyableImageUrlsFromMarkdownUnmemoized = (
  markdown: string,
): string[] => {
  if (markdown.trim() === '') return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const candidate of imageUrlCandidatesFromMarkdown(markdown)) {
    let value: string;
    try {
      value =
        candidate.kind === 'markdown'
          ? encodeMarkdownImageUrl(candidate.raw)
          : candidate.raw;
    } catch {
      continue;
    }
    value = decodeHtmlReferences(value);
    if (seen.has(value)) continue;
    seen.add(value);
    if (isProxyableImageUrl(value)) urls.push(value);
  }
  return urls;
};

export const sharedConsoleImageUrlMemo = createDefaultImageUrlMemo(
  extractProxyableImageUrlsFromMarkdownUnmemoized,
);

export const extractProxyableImageUrlsFromMarkdown = (
  markdown: string,
): string[] => sharedConsoleImageUrlMemo.imageUrls(markdown);

export const createImagePrefetcher = (options: {
  fetchImage: (proxyUrl: string, signal: AbortSignal) => Promise<void>;
  buildProxyUrl: (src: string, itemUrl: string) => string;
  dedupeKeyOf?: (src: string, itemUrl: string) => string;
  hasStoredCopy?: (proxyUrl: string) => Promise<boolean>;
  awaitServiceWorkerControl?: () => Promise<void>;
  concurrency: number;
  maxAttempts?: number;
  timeoutMs?: number;
  gate?: ConsoleRequestPriorityGate;
  protectImages?: (
    proxyUrls: string[],
    boardGroups?: BoardImageProtectionGroup[],
  ) => void | Promise<boolean | void>;
  protectAddedImages?: (
    addedProxyUrls: string[],
    boardGroups?: BoardImageProtectionGroup[],
  ) => void;
}): {
  enqueue: (itemUrl: string, markdownSources: string[]) => void;
  prioritize: (itemUrl: string) => void;
  protectItems: (itemUrls: string[], boardGroups?: BoardImageGroup[]) => void;
  setBackgroundBoardItemUrls: (boardKey: string, itemUrls: string[]) => void;
  addBackgroundBoardItemUrls: (boardKey: string, itemUrls: string[]) => void;
  pendingCount: () => number;
  whenIdle: () => Promise<void>;
  isIdle: () => boolean;
  setOpenItemUrl: (itemUrl: string | null) => void;
  mayStartVideoPrefetch: (itemUrl: string) => boolean;
  whenVideoPrefetchMayStart: (itemUrl: string) => Promise<void>;
  setPreferredItemUrls: (itemUrls: string[]) => void;
  retryFailed: () => void;
  retryNetworkFailed: () => void;
  retryNetworkFailedOnReachable: () => void;
} => {
  const queue: Array<{
    src: string;
    itemUrl: string;
    itemUrls: Set<string>;
    attempts: number;
    networkFailures: number;
  }> = [];
  const seen = new Set<string>();
  const storedCopyKeys = new Set<string>();
  const failed = new Map<string, (typeof queue)[number]>();
  const networkFailedKeys = new Set<string>();
  const reachableRetryCounts = new Map<string, number>();
  const queuedBySrc = new Map<string, (typeof queue)[number]>();
  const keyOf = (src: string, itemUrl: string): string =>
    options.dedupeKeyOf ? options.dedupeKeyOf(src, itemUrl) : src;
  let inFlight = 0;
  let priorityItemUrl: string | undefined;
  let openItemUrl: string | null = null;
  let protectedItemUrls = new Set<string>();
  let preferredItemUrls = new Set<string>();
  const idleWaiters: Array<() => void> = [];
  const videoPrefetchWaiters = new Map<string, Array<() => void>>();
  const isIdle = (): boolean =>
    queue.length === 0 && inFlight === 0 && networkRetryItems.length === 0;
  const hasPendingImageForItem = (itemUrl: string): boolean => {
    const imageSources = imageSrcsByItemUrl.get(itemUrl);
    if (imageSources === undefined || imageSources.size === 0) return false;
    return Array.from(imageSources).some((src) => {
      const key = keyOf(src, itemUrl);
      if (queuedBySrc.has(key)) return true;
      return Array.from(running).some(
        (runningItem) =>
          keyOf(runningItem.item.src, runningItem.item.itemUrl) === key,
      );
    });
  };
  const mayStartVideoPrefetch = (itemUrl: string): boolean =>
    isIdle() || (openItemUrl === itemUrl && !hasPendingImageForItem(itemUrl));
  const notifyVideoPrefetchWaiters = (): void => {
    for (const [itemUrl, waiters] of videoPrefetchWaiters) {
      if (!mayStartVideoPrefetch(itemUrl)) continue;
      videoPrefetchWaiters.delete(itemUrl);
      for (const resolve of waiters) resolve();
    }
  };
  const notifyIdleWaiters = (): void => {
    if (!isIdle()) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  };
  let boardGroups: BoardImageGroup[] | undefined;
  let lastPostedProxyUrls: Set<string> | undefined;
  let lastPostedBoardGroups: Map<string, Set<string>> | undefined;
  const pendingBoards = new Map<
    string,
    { sequence: number; released: Set<string>; needsResend: boolean }
  >();
  let boardSequence = 0;
  let protectedImagesReportTimer: ReturnType<typeof setTimeout> | undefined;
  let protectedImagesReportMaxTimer: ReturnType<typeof setTimeout> | undefined;
  let networkRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let networkRetryFailures = 0;
  let networkFailedRetryPending = false;
  const networkRetryItems: Array<(typeof queue)[number]> = [];
  const backgroundBoardItemUrls = new Map<string, string[]>();
  const isBackgroundItemUrl = (itemUrl: string): boolean =>
    Array.from(backgroundBoardItemUrls.values()).some((itemUrls) =>
      itemUrls.includes(itemUrl),
    );
  const effectiveBoardGroups = (): BoardImageGroup[] | undefined => {
    if (boardGroups === undefined) return undefined;
    const merged = new Map<string, string[]>();
    for (const group of boardGroups) {
      merged.set(group.boardKey, [...group.itemUrls]);
    }
    for (const [boardKey, itemUrls] of backgroundBoardItemUrls) {
      merged.set(boardKey, [...(merged.get(boardKey) ?? []), ...itemUrls]);
    }
    return Array.from(merged, ([boardKey, itemUrls]) => ({
      boardKey,
      itemUrls: Array.from(new Set(itemUrls)),
    }));
  };
  const imageSrcsByItemUrl = new Map<string, Set<string>>();
  const proxyUrlsByItemUrl = new Map<string, Map<string, string>>();
  const gate = options.gate;
  const running = new Set<{
    item: (typeof queue)[number];
    controller: AbortController;
    release: () => void;
    abortedByForeground: boolean;
    settled: boolean;
  }>();
  const maxAttempts = options.maxAttempts ?? 1;
  let serviceWorkerControlReady =
    options.awaitServiceWorkerControl === undefined;
  let retryFailedItems: (
    onlyNetworkFailures: boolean,
    resetAttempts?: boolean,
  ) => void = () => undefined;
  const releaseNetworkRetryItems = (): void => {
    queue.push(...networkRetryItems.splice(0));
    reorderQueue();
  };
  const scheduleNetworkRetry = (): void => {
    if (networkRetryTimer !== undefined) return;
    const delay = Math.min(
      IMAGE_NETWORK_RETRY_MAX_MS,
      IMAGE_NETWORK_RETRY_BASE_MS * 2 ** networkRetryFailures,
    );
    networkRetryFailures += 1;
    networkRetryTimer = setTimeout(() => {
      networkRetryTimer = undefined;
      releaseNetworkRetryItems();
      pump();
    }, delay);
  };
  const pump = (): void => {
    notifyIdleWaiters();
    notifyVideoPrefetchWaiters();
    while (inFlight < options.concurrency && queue.length > 0) {
      if (!serviceWorkerControlReady) return;
      const release =
        gate === undefined
          ? () => undefined
          : gate.tryStartBackground('speculative', 'image');
      if (release === null) return;
      const item = queue.shift();
      if (item === undefined) {
        release();
        return;
      }
      queuedBySrc.delete(keyOf(item.src, item.itemUrl));
      inFlight += 1;
      const runningItem = {
        item,
        controller: new AbortController(),
        release,
        abortedByForeground: false,
        settled: false,
      };
      item.attempts += 1;
      running.add(runningItem);
      const finish = (): boolean => {
        if (runningItem.settled) return false;
        runningItem.settled = true;
        running.delete(runningItem);
        inFlight -= 1;
        runningItem.release();
        return true;
      };
      const timeoutId =
        options.timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              if (!finish()) return;
              runningItem.controller.abort();
              const key = keyOf(item.src, item.itemUrl);
              if (item.attempts < maxAttempts) {
                queue.push(item);
                queuedBySrc.set(key, item);
              } else {
                seen.delete(key);
                failed.set(key, item);
                networkFailedKeys.add(key);
                if (
                  (reachableRetryCounts.get(key) ?? 0) < RECONNECT_RETRY_LIMIT
                ) {
                  networkFailedRetryPending = true;
                }
              }
              pump();
            }, options.timeoutMs);
      const proxyUrl = options.buildProxyUrl(item.src, item.itemUrl);
      const requestImage = (): Promise<void> =>
        options.fetchImage(proxyUrl, runningItem.controller.signal);
      const requestStoredOrImage = (): Promise<void> =>
        options.hasStoredCopy === undefined
          ? requestImage()
          : options.hasStoredCopy(proxyUrl).then((stored) => {
              if (stored) {
                storedCopyKeys.add(keyOf(item.src, item.itemUrl));
                return;
              }
              if (!runningItem.controller.signal.aborted) return requestImage();
            });
      const requested = requestStoredOrImage();
      void requested.then(
        () => {
          if (timeoutId !== undefined) clearTimeout(timeoutId);
          if (runningItem.abortedByForeground || !finish()) return;
          const key = keyOf(item.src, item.itemUrl);
          failed.delete(key);
          networkFailedKeys.delete(key);
          reachableRetryCounts.delete(key);
          item.networkFailures = 0;
          networkRetryFailures = 0;
          pump();
        },
        (error: unknown) => {
          if (timeoutId !== undefined) clearTimeout(timeoutId);
          if (runningItem.abortedByForeground || runningItem.settled) return;
          const key = keyOf(item.src, item.itemUrl);
          if (error instanceof ConsoleImageNetworkError) {
            item.attempts -= 1;
            item.networkFailures += 1;
            if (item.networkFailures < IMAGE_NETWORK_FAILURE_LIMIT) {
              networkRetryItems.push(item);
              queuedBySrc.set(key, item);
              scheduleNetworkRetry();
            } else {
              seen.delete(key);
              failed.set(key, item);
              networkFailedKeys.add(key);
              if (
                (reachableRetryCounts.get(key) ?? 0) < RECONNECT_RETRY_LIMIT
              ) {
                networkFailedRetryPending = true;
              }
            }
          } else {
            seen.delete(key);
            failed.set(key, item);
            networkFailedKeys.delete(key);
            reachableRetryCounts.delete(key);
          }
          finish();
          console.warn(`Failed to prefetch console image ${item.src}:`, error);
          pump();
        },
      );
    }
  };
  if (options.awaitServiceWorkerControl !== undefined) {
    options.awaitServiceWorkerControl().then(() => {
      serviceWorkerControlReady = true;
      pump();
    });
  }
  if (gate !== undefined) {
    gate.onForegroundStart(() => {
      Array.from(running).forEach((runningItem) => {
        runningItem.abortedByForeground = true;
        runningItem.settled = true;
        running.delete(runningItem);
        queue.unshift(runningItem.item);
        queuedBySrc.set(
          keyOf(runningItem.item.src, runningItem.item.itemUrl),
          runningItem.item,
        );
        runningItem.controller.abort();
        runningItem.release();
        inFlight -= 1;
      });
      pump();
    });
    gate.onBackgroundMayStart(pump);
  }
  const queueRankOf = (item: (typeof queue)[number]): number => {
    if (priorityItemUrl !== undefined && item.itemUrls.has(priorityItemUrl)) {
      return 0;
    }
    return Array.from(item.itemUrls).some(
      (itemUrl) =>
        protectedItemUrls.has(itemUrl) || preferredItemUrls.has(itemUrl),
    )
      ? 1
      : 2;
  };
  const reorderQueue = (): void => {
    const prioritized: (typeof queue)[number][] = [];
    const protectedItems: (typeof queue)[number][] = [];
    const remaining: (typeof queue)[number][] = [];
    for (const item of queue) {
      const rank = queueRankOf(item);
      if (rank === 0) prioritized.push(item);
      else if (rank === 1) protectedItems.push(item);
      else remaining.push(item);
    }
    queue.splice(
      0,
      queue.length,
      ...prioritized,
      ...protectedItems,
      ...remaining,
    );
  };
  retryFailedItems = (
    onlyNetworkFailures: boolean,
    resetAttempts = true,
  ): void => {
    if (networkRetryTimer !== undefined) {
      clearTimeout(networkRetryTimer);
      networkRetryTimer = undefined;
    }
    networkRetryFailures = 0;
    releaseNetworkRetryItems();
    for (const [key, item] of failed) {
      if (queuedBySrc.has(key)) continue;
      if (onlyNetworkFailures && !networkFailedKeys.has(key)) continue;
      if (
        onlyNetworkFailures &&
        resetAttempts === false &&
        (reachableRetryCounts.get(key) ?? 0) >= RECONNECT_RETRY_LIMIT
      ) {
        continue;
      }
      if (onlyNetworkFailures && resetAttempts === false) {
        reachableRetryCounts.set(key, (reachableRetryCounts.get(key) ?? 0) + 1);
      }
      failed.delete(key);
      networkFailedKeys.delete(key);
      item.attempts = resetAttempts ? 0 : maxAttempts;
      item.networkFailures = 0;
      seen.add(key);
      queue.push(item);
      queuedBySrc.set(key, item);
    }
    reorderQueue();
    pump();
  };
  const retryNetworkFailedOnReachable = (): void => {
    if (!networkFailedRetryPending && networkRetryItems.length === 0) return;
    networkFailedRetryPending = false;
    void Promise.resolve().then(() => {
      retryFailedItems(true, false);
    });
  };
  const proxyUrlsOf = (itemUrls: Iterable<string>): Set<string> => {
    const proxyUrls = new Set<string>();
    for (const itemUrl of itemUrls) {
      const imageSrcs = imageSrcsByItemUrl.get(itemUrl);
      if (imageSrcs === undefined) continue;
      const proxyUrlsBySrc =
        proxyUrlsByItemUrl.get(itemUrl) ?? new Map<string, string>();
      proxyUrlsByItemUrl.set(itemUrl, proxyUrlsBySrc);
      imageSrcs.forEach((src) => {
        let proxyUrl = proxyUrlsBySrc.get(src);
        if (proxyUrl === undefined) {
          proxyUrl = options.buildProxyUrl(src, itemUrl);
          proxyUrlsBySrc.set(src, proxyUrl);
        }
        proxyUrls.add(proxyUrl);
      });
    }
    return proxyUrls;
  };
  const reportProtectedImages = (): void => {
    const proxyUrlSet = proxyUrlsOf(protectedItemUrls);
    const proxyUrls = Array.from(proxyUrlSet);
    const groups = effectiveBoardGroups();
    const nextProxyUrlsByBoardKey =
      groups === undefined
        ? undefined
        : new Map(
            groups.map((group) => [
              group.boardKey,
              proxyUrlsOf(group.itemUrls),
            ]),
          );
    const boardGroupsChanged =
      lastPostedBoardGroups === undefined ||
      nextProxyUrlsByBoardKey === undefined ||
      lastPostedBoardGroups.size !== nextProxyUrlsByBoardKey.size ||
      Array.from(nextProxyUrlsByBoardKey).some(
        ([boardKey, next]) =>
          !sameSet(lastPostedBoardGroups?.get(boardKey) ?? new Set(), next),
      );
    if (
      lastPostedProxyUrls !== undefined &&
      sameSet(lastPostedProxyUrls, proxyUrlSet) &&
      !Array.from(pendingBoards.values()).some(
        (pending) => pending.needsResend,
      ) &&
      ((lastPostedBoardGroups === undefined &&
        nextProxyUrlsByBoardKey === undefined) ||
        (!boardGroupsChanged && nextProxyUrlsByBoardKey !== undefined))
    ) {
      return;
    }
    if (options.protectImages === undefined) return;
    if (nextProxyUrlsByBoardKey === undefined) {
      options.protectImages(proxyUrls);
      lastPostedProxyUrls = proxyUrlSet;
      lastPostedBoardGroups = undefined;
      return;
    }
    if (groups === undefined) pendingBoards.clear();
    const boardKeys = new Set([
      ...(lastPostedBoardGroups?.keys() ?? []),
      ...nextProxyUrlsByBoardKey.keys(),
      ...pendingBoards.keys(),
    ]);
    const payload: BoardImageProtectionGroup[] = Array.from(boardKeys)
      .filter(
        (boardKey) =>
          lastPostedBoardGroups === undefined ||
          pendingBoards.get(boardKey)?.needsResend === true ||
          !sameSet(
            lastPostedBoardGroups.get(boardKey) ?? new Set<string>(),
            nextProxyUrlsByBoardKey.get(boardKey) ?? new Set<string>(),
          ),
      )
      .map((boardKey) => {
        const next = nextProxyUrlsByBoardKey.get(boardKey) ?? new Set<string>();
        const previous =
          lastPostedBoardGroups?.get(boardKey) ?? new Set<string>();
        const pending = pendingBoards.get(boardKey);
        const released = new Set(pending?.released ?? []);
        for (const proxyUrl of previous)
          if (!next.has(proxyUrl)) released.add(proxyUrl);
        for (const proxyUrl of next) released.delete(proxyUrl);
        const sequence = ++boardSequence;
        pendingBoards.set(boardKey, { sequence, released, needsResend: false });
        return {
          boardKey,
          imageProxyUrls: Array.from(next),
          releasedImageProxyUrls: Array.from(released),
        };
      });
    const sentSequences = payload.map(
      ({ boardKey }) =>
        [boardKey, pendingBoards.get(boardKey)?.sequence] as const,
    );
    const result = options.protectImages(proxyUrls, payload);
    Promise.resolve(result)
      .then((written) => {
        if (written === undefined) return;
        for (const [boardKey, sequence] of sentSequences) {
          const pending = pendingBoards.get(boardKey);
          if (pending === undefined || pending.sequence !== sequence) continue;
          if (written) pendingBoards.delete(boardKey);
          else pending.needsResend = true;
        }
      })
      .catch((error) => {
        console.warn('Failed to send console image protection:', error);
        for (const [boardKey, sequence] of sentSequences) {
          const pending = pendingBoards.get(boardKey);
          if (pending === undefined || pending.sequence !== sequence) continue;
          pending.needsResend = true;
        }
      });
    lastPostedProxyUrls = proxyUrlSet;
    lastPostedBoardGroups = nextProxyUrlsByBoardKey;
  };
  const recordProtectedImageAdditions = (
    proxyUrls: Set<string>,
    itemUrl: string,
  ): void => {
    const groups = effectiveBoardGroups();
    const boardGroupsForAddition =
      groups === undefined
        ? undefined
        : groups
            .filter((group) => group.itemUrls.includes(itemUrl))
            .map((group) => ({
              boardKey: group.boardKey,
              imageProxyUrls: Array.from(proxyUrls),
              releasedImageProxyUrls: [],
            }));
    options.protectAddedImages?.(Array.from(proxyUrls), boardGroupsForAddition);
    lastPostedProxyUrls = new Set([
      ...(lastPostedProxyUrls ?? []),
      ...proxyUrls,
    ]);
    if (groups !== undefined) {
      const next = new Map(lastPostedBoardGroups ?? []);
      for (const group of boardGroupsForAddition ?? []) {
        const released = new Set(pendingBoards.get(group.boardKey)?.released);
        for (const proxyUrl of proxyUrls) released.delete(proxyUrl);
        pendingBoards.set(group.boardKey, {
          sequence: ++boardSequence,
          released,
          needsResend: true,
        });
        next.set(
          group.boardKey,
          new Set([...(next.get(group.boardKey) ?? []), ...proxyUrls]),
        );
      }
      lastPostedBoardGroups = next;
    }
  };
  const flushProtectedImagesReport = (): void => {
    if (protectedImagesReportTimer !== undefined) {
      clearTimeout(protectedImagesReportTimer);
      protectedImagesReportTimer = undefined;
    }
    if (protectedImagesReportMaxTimer !== undefined) {
      clearTimeout(protectedImagesReportMaxTimer);
      protectedImagesReportMaxTimer = undefined;
    }
    reportProtectedImages();
  };
  const scheduleProtectedImagesReport = (): void => {
    if (protectedImagesReportMaxTimer === undefined) {
      protectedImagesReportMaxTimer = setTimeout(() => {
        protectedImagesReportMaxTimer = undefined;
        if (protectedImagesReportTimer !== undefined) {
          clearTimeout(protectedImagesReportTimer);
          protectedImagesReportTimer = undefined;
        }
        reportProtectedImages();
      }, PROTECTED_IMAGES_REPORT_MAX_WAIT_MS);
    }
    if (protectedImagesReportTimer !== undefined) {
      clearTimeout(protectedImagesReportTimer);
    }
    protectedImagesReportTimer = setTimeout(() => {
      protectedImagesReportTimer = undefined;
      if (protectedImagesReportMaxTimer !== undefined) {
        clearTimeout(protectedImagesReportMaxTimer);
        protectedImagesReportMaxTimer = undefined;
      }
      reportProtectedImages();
    }, PROTECTED_IMAGES_REPORT_DEBOUNCE_MS);
  };
  const prioritize = (itemUrl: string): void => {
    priorityItemUrl = itemUrl;
    const prioritized: (typeof queue)[number][] = [];
    const remaining: (typeof queue)[number][] = [];
    for (const item of queue) {
      if (item.itemUrls.has(itemUrl)) prioritized.push(item);
      else remaining.push(item);
    }
    queue.splice(0, queue.length, ...prioritized, ...remaining);
  };
  return {
    enqueue: (itemUrl, markdownSources) => {
      let queueChanged = false;
      const addedImageSources = new Set<string>();
      for (const markdown of markdownSources) {
        for (const src of extractProxyableImageUrlsFromMarkdown(markdown)) {
          const itemSrcs = imageSrcsByItemUrl.get(itemUrl) ?? new Set<string>();
          const isNewPair = !itemSrcs.has(src);
          itemSrcs.add(src);
          imageSrcsByItemUrl.set(itemUrl, itemSrcs);
          if (isNewPair) addedImageSources.add(src);
          const key = keyOf(src, itemUrl);
          if (storedCopyKeys.has(key)) continue;
          if (seen.has(key)) {
            const queuedItem = queuedBySrc.get(key);
            queuedItem?.itemUrls.add(itemUrl);
            continue;
          }
          seen.add(key);
          const item = {
            src,
            itemUrl,
            itemUrls: new Set([itemUrl]),
            attempts: 0,
            networkFailures: 0,
          };
          queue.push(item);
          queuedBySrc.set(key, item);
          queueChanged = true;
        }
      }
      if (
        queueChanged &&
        (priorityItemUrl !== undefined ||
          protectedItemUrls.size > 0 ||
          preferredItemUrls.size > 0)
      ) {
        reorderQueue();
      }
      if (
        addedImageSources.size > 0 &&
        (protectedItemUrls.has(itemUrl) || isBackgroundItemUrl(itemUrl))
      ) {
        const addedProxyUrls = new Set<string>();
        for (const src of addedImageSources) {
          const proxyUrlsBySrc =
            proxyUrlsByItemUrl.get(itemUrl) ?? new Map<string, string>();
          proxyUrlsByItemUrl.set(itemUrl, proxyUrlsBySrc);
          let proxyUrl = proxyUrlsBySrc.get(src);
          if (proxyUrl === undefined) {
            proxyUrl = options.buildProxyUrl(src, itemUrl);
            proxyUrlsBySrc.set(src, proxyUrl);
          }
          addedProxyUrls.add(proxyUrl);
        }
        if (options.protectAddedImages !== undefined) {
          recordProtectedImageAdditions(addedProxyUrls, itemUrl);
        } else if (queueChanged) {
          scheduleProtectedImagesReport();
        }
      }
      pump();
    },
    prioritize,
    retryFailed: () => retryFailedItems(false),
    retryNetworkFailed: () => {
      networkFailedRetryPending = false;
      retryFailedItems(true);
    },
    retryNetworkFailedOnReachable,
    protectItems: (itemUrls, nextBoardGroups) => {
      boardGroups = nextBoardGroups;
      const nextProtectedItemUrls = new Set(itemUrls);
      const retainedImageSources = new Set<string>();
      nextProtectedItemUrls.forEach((itemUrl) => {
        imageSrcsByItemUrl.get(itemUrl)?.forEach((src) => {
          retainedImageSources.add(keyOf(src, itemUrl));
        });
      });
      protectedItemUrls.forEach((itemUrl) => {
        if (nextProtectedItemUrls.has(itemUrl)) return;
        imageSrcsByItemUrl.get(itemUrl)?.forEach((src) => {
          const key = keyOf(src, itemUrl);
          if (!retainedImageSources.has(key)) seen.delete(key);
        });
      });
      protectedItemUrls = nextProtectedItemUrls;
      reorderQueue();
      if (protectedItemUrls.size > 0) {
        flushProtectedImagesReport();
      }
    },
    setBackgroundBoardItemUrls: (boardKey, itemUrls) => {
      backgroundBoardItemUrls.set(boardKey, itemUrls);
      if (boardGroups !== undefined) {
        flushProtectedImagesReport();
      }
    },
    addBackgroundBoardItemUrls: (boardKey, itemUrls) => {
      backgroundBoardItemUrls.set(boardKey, [
        ...(backgroundBoardItemUrls.get(boardKey) ?? []),
        ...itemUrls,
      ]);
      if (boardGroups !== undefined) {
        flushProtectedImagesReport();
      }
    },
    pendingCount: () => queue.length + networkRetryItems.length + inFlight,
    whenIdle: () =>
      isIdle()
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            idleWaiters.push(resolve);
          }),
    isIdle: () => isIdle(),
    setOpenItemUrl: (itemUrl) => {
      openItemUrl = itemUrl;
      notifyVideoPrefetchWaiters();
    },
    mayStartVideoPrefetch,
    whenVideoPrefetchMayStart: (itemUrl) =>
      mayStartVideoPrefetch(itemUrl)
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const waiters = videoPrefetchWaiters.get(itemUrl) ?? [];
            waiters.push(resolve);
            videoPrefetchWaiters.set(itemUrl, waiters);
          }),
    setPreferredItemUrls: (itemUrls) => {
      preferredItemUrls = new Set(itemUrls);
      reorderQueue();
    },
  };
};

export { CONSOLE_IMAGE_CACHE_NAME } from './attachmentMedia';

let consoleImageCachePromise: Promise<Cache> | undefined;
const storedImageCacheKeys = new Set<string>();

const repositoryOfItemUrl = (itemUrl: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(itemUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
    return null;
  }
  const match = parsed.pathname.match(
    /^\/([^/]+)\/([^/]+)\/(?:issues|pull)\/\d+$/,
  );
  return match === null ? null : `${match[1]}/${match[2]}`;
};

export const storedImageCacheKeyOf = (proxyUrl: string): string | null => {
  const params = new URL(proxyUrl, window.location.href).searchParams;
  const imageUrl = params.get('url');
  const itemUrl = params.get('itemUrl');
  if (imageUrl === null || itemUrl === null) return null;
  const repository = repositoryOfItemUrl(itemUrl);
  if (repository === null) return null;
  return `/api/img?url=${encodeURIComponent(imageUrl)}&repo=${encodeURIComponent(repository)}`;
};

const storedImageCacheIndexKeyOf = (proxyUrl: string): string | null => {
  const cacheKey = storedImageCacheKeyOf(proxyUrl);
  return cacheKey === null
    ? null
    : new URL(cacheKey, window.location.href).href;
};

export const hasStoredImageCopySynchronously = (proxyUrl: string): boolean => {
  const cacheKey = storedImageCacheIndexKeyOf(proxyUrl);
  return cacheKey !== null && storedImageCacheKeys.has(cacheKey);
};

const initializeStoredImageCopyIndex = async (): Promise<void> => {
  try {
    if (typeof caches === 'undefined') return;
    if (typeof caches.keys !== 'function') return;
    if (!(await caches.keys()).includes(IMAGE_CACHE_NAME)) return;
    let cachePromise = consoleImageCachePromise;
    if (cachePromise === undefined) {
      cachePromise = caches.open(IMAGE_CACHE_NAME);
      consoleImageCachePromise = cachePromise;
    }
    const cache = await cachePromise;
    for (const request of await cache.keys()) {
      storedImageCacheKeys.add(request.url);
    }
  } catch (cause: unknown) {
    console.warn('Failed to initialize the stored image copy index:', cause);
  }
};

export const hasStoredImageCopy = async (
  proxyUrl: string,
): Promise<boolean> => {
  try {
    if (typeof caches === 'undefined') return false;
    const cacheKey = storedImageCacheKeyOf(proxyUrl);
    if (cacheKey === null) return false;
    let cachePromise = consoleImageCachePromise;
    if (cachePromise === undefined) {
      cachePromise = caches.open(IMAGE_CACHE_NAME);
      consoleImageCachePromise = cachePromise;
    }
    let cache: Cache;
    try {
      cache = await cachePromise;
    } catch (cause: unknown) {
      if (consoleImageCachePromise === cachePromise) {
        consoleImageCachePromise = undefined;
      }
      throw cause;
    }
    const stored = (await cache.match(cacheKey)) !== undefined;
    if (stored)
      storedImageCacheKeys.add(new URL(cacheKey, window.location.href).href);
    return stored;
  } catch (cause: unknown) {
    console.warn(`Failed to look up the stored copy of ${proxyUrl}:`, cause);
    return false;
  }
};

if (typeof window !== 'undefined') {
  void initializeStoredImageCopyIndex();
}

export const awaitServiceWorkerControl = (): Promise<void> => {
  const serviceWorker = navigator.serviceWorker;
  if (serviceWorker === undefined) return Promise.resolve();
  if (serviceWorker.controller !== null) return Promise.resolve();
  return new Promise<void>((resolve) => {
    serviceWorker.addEventListener('controllerchange', () => resolve(), {
      once: true,
    });
  });
};

export const sharedConsoleImagePrefetcher = createImagePrefetcher({
  concurrency: 8,
  maxAttempts: 3,
  timeoutMs: 30000,
  gate: sharedConsoleRequestPriorityGate,
  buildProxyUrl: buildImageProxyUrl,
  dedupeKeyOf: buildImageProxyUrl,
  hasStoredCopy: 'caches' in globalThis ? hasStoredImageCopy : undefined,
  awaitServiceWorkerControl:
    typeof navigator !== 'undefined' && navigator.serviceWorker !== undefined
      ? awaitServiceWorkerControl
      : undefined,
  protectImages: sendConsoleImageProtectionToServiceWorker,
  protectAddedImages: sendConsoleImageProtectionAdditionToServiceWorker,
  fetchImage: async (proxyUrl, signal) => {
    let response: Response;
    try {
      response = await fetchConsolePrefetch(proxyUrl, signal);
    } catch (cause: unknown) {
      throw new ConsoleImageNetworkError(cause);
    }
    if (!response.ok)
      throw new Error(`image prefetch responded ${response.status}`);
    await response.blob();
  },
});

if (typeof window !== 'undefined') {
  const retry = (): void => {
    void Promise.resolve().then(() => {
      sharedConsoleImagePrefetcher.retryNetworkFailed();
    });
  };
  const retryOnReachable = (): void => {
    sharedConsoleImagePrefetcher.retryNetworkFailedOnReachable();
  };
  window.addEventListener('online', retry);
  window.addEventListener(CONSOLE_SERVER_REACHABLE_EVENT, retryOnReachable);
}
