import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import type { AttachmentKind } from '../../lib/attachmentMedia';
import { sharedConsoleRequestPriorityGate } from '../../lib/consoleRequestPriorityGate';
import {
  lookupRetainedStoredVideo,
  recordVideoShownWhenLoaded,
} from '../../lib/consoleVideoPrefetch';
import {
  type ImageProxyUrlBuilder,
  rewriteGitHubImageSources,
} from '../../lib/imageProxy';
import {
  type ConsoleMarkdownSegment,
  type ConsoleRepoContext,
  renderMarkdownToSafeHtml,
  splitMarkdownSegments,
} from '../../lib/markdown';
import { countMarkdownCheckboxes } from '../../lib/markdownCheckboxToggle';
import { MERMAID_FRAME_SOURCE } from '../../lib/mermaidFrameSource';
import { parseGitHubReferenceUrl } from '../../logic/references';
import { ConsoleInlineCodeCopy } from '../shared/ConsoleInlineCodeCopy';
import { ConsoleCopyCodeButton } from './ConsoleCopyCodeButton';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';
import { ConsoleMermaidDiagram } from './ConsoleMermaidDiagram';

export type ConsoleReferenceLinkRenderer = (
  href: string,
  fallbackText: string,
) => ReactNode;

export type ConsoleCheckboxToggleHandler = (
  checkboxIndex: number,
  checked: boolean,
) => void;

export type ConsoleMarkdownViewProps = {
  body: string;
  deferRendering?: boolean;
  mermaidFrameSource?: string;
  mermaidFrameDocument?: MermaidFrameDocumentState;
  buildImageProxyUrl?: ImageProxyUrlBuilder;
  itemUrl?: string;
  renderReferenceLink?: ConsoleReferenceLinkRenderer;
  repoContext?: ConsoleRepoContext;
  onCheckboxToggle?: ConsoleCheckboxToggleHandler;
  attachmentKinds?: ReadonlyMap<string, AttachmentKind>;
};

type ConsoleMarkdownHtmlBlockProps = {
  source: string;
  checkboxIndexOffset: number;
  buildImageProxyUrl?: ImageProxyUrlBuilder;
  itemUrl?: string;
  renderReferenceLink?: ConsoleReferenceLinkRenderer;
  repoContext?: ConsoleRepoContext;
  onCheckboxToggle?: ConsoleCheckboxToggleHandler;
  attachmentKinds?: ReadonlyMap<string, AttachmentKind>;
};

const attachmentKindsSignature = (
  attachmentKinds: ReadonlyMap<string, AttachmentKind> | undefined,
): string =>
  attachmentKinds === undefined
    ? ''
    : [...attachmentKinds.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([url, kind]) => `${url}\u0000${kind}`)
        .join('\u0001');

const checkboxCountInSegment = (segment: ConsoleMarkdownSegment): number =>
  segment.kind === 'markdown' ? countMarkdownCheckboxes(segment.source) : 0;

const checkboxIndexOffsetsBySegment = (
  segments: ConsoleMarkdownSegment[],
): number[] => {
  const offsets: number[] = [];
  let checkboxesRenderedSoFar = 0;
  segments.forEach((segment) => {
    offsets.push(checkboxesRenderedSoFar);
    checkboxesRenderedSoFar += checkboxCountInSegment(segment);
  });
  return offsets;
};

type ReferenceMount = {
  key: string;
  host: HTMLElement;
  href: string;
  fallbackText: string;
};

const collectReferenceMounts = (container: HTMLElement): ReferenceMount[] => {
  const anchors = container.querySelectorAll<HTMLAnchorElement>('a[href]');
  const mounts: ReferenceMount[] = [];
  anchors.forEach((anchor, index) => {
    const href = anchor.getAttribute('href') ?? '';
    if (parseGitHubReferenceUrl(href) === null) {
      return;
    }
    const fallbackText = anchor.textContent ?? href;
    const host = document.createElement('span');
    host.className = 'console-markdown-reference-host';
    anchor.replaceWith(host);
    mounts.push({ key: `${index}:${href}`, host, href, fallbackText });
  });
  return mounts;
};

type CodeBlockMount = {
  key: string;
  host: HTMLElement;
  code: string;
};

const collectCodeBlockMounts = (container: HTMLElement): CodeBlockMount[] => {
  const codeElements = container.querySelectorAll<HTMLElement>('pre > code');
  const mounts: CodeBlockMount[] = [];
  codeElements.forEach((codeElement, index) => {
    const preElement = codeElement.parentElement;
    if (preElement === null) {
      return;
    }
    const code = codeElement.textContent ?? '';
    const wrapper = document.createElement('div');
    wrapper.className = 'console-markdown-code-block';
    const host = document.createElement('div');
    host.className = 'console-markdown-code-copy-host';
    preElement.replaceWith(wrapper);
    wrapper.append(host, preElement);
    mounts.push({ key: `code:${index}`, host, code });
  });
  return mounts;
};

type ImageMount = {
  key: string;
  host: HTMLElement;
  src: string;
  alt: string;
  width: string | null;
  height: string | null;
};

const collectImageMounts = (container: HTMLElement): ImageMount[] => {
  const imageElements = container.querySelectorAll<HTMLImageElement>('img');
  const mounts: ImageMount[] = [];
  imageElements.forEach((imageElement, index) => {
    const src = imageElement.getAttribute('src') ?? '';
    const alt = imageElement.getAttribute('alt') ?? '';
    const width = imageElement.getAttribute('width');
    const height = imageElement.getAttribute('height');
    const host = document.createElement('span');
    host.className = 'console-markdown-image-host';
    imageElement.replaceWith(host);
    mounts.push({
      key: `image:${index}:${src}`,
      host,
      src,
      alt,
      width,
      height,
    });
  });
  return mounts;
};

type InlineCodeMount = {
  key: string;
  host: HTMLElement;
  code: string;
};

const collectInlineCodeMounts = (container: HTMLElement): InlineCodeMount[] => {
  const codeElements = container.querySelectorAll<HTMLElement>('code');
  const mounts: InlineCodeMount[] = [];
  codeElements.forEach((codeElement, index) => {
    if (codeElement.closest('pre') !== null) {
      return;
    }
    const code = codeElement.textContent ?? '';
    const host = document.createElement('span');
    host.className = 'console-markdown-inline-code-host';
    codeElement.replaceWith(host);
    mounts.push({ key: `inline-code:${index}`, host, code });
  });
  return mounts;
};

const attachCheckboxClickHandlers = (
  container: HTMLElement,
  onCheckboxToggle: ConsoleCheckboxToggleHandler | undefined,
): (() => void) => {
  const checkboxes = Array.from(
    container.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"][data-checkbox-index]',
    ),
  );
  const detachers = checkboxes.flatMap((checkbox) => {
    const indexAttribute = checkbox.getAttribute('data-checkbox-index');
    if (indexAttribute === null) {
      return [];
    }
    const checkboxIndex = Number(indexAttribute);
    if (onCheckboxToggle === undefined) {
      const blockClick = (event: Event): void => {
        event.preventDefault();
      };
      checkbox.addEventListener('click', blockClick);
      return [() => checkbox.removeEventListener('click', blockClick)];
    }
    checkbox.disabled = false;
    const handleClick = (): void => {
      onCheckboxToggle(checkboxIndex, checkbox.checked);
    };
    checkbox.addEventListener('click', handleClick);
    return [() => checkbox.removeEventListener('click', handleClick)];
  });
  return () => {
    detachers.forEach((detach) => {
      detach();
    });
  };
};

const ConsoleMarkdownHtmlBlock = ({
  source,
  checkboxIndexOffset,
  buildImageProxyUrl,
  renderReferenceLink,
  repoContext,
  onCheckboxToggle,
  itemUrl,
  attachmentKinds,
}: ConsoleMarkdownHtmlBlockProps) => {
  const kindsSignature = attachmentKindsSignature(attachmentKinds);
  const repoOwner = repoContext?.owner;
  const repoName = repoContext?.repo;
  const attachmentKindsRef = useRef(attachmentKinds);
  attachmentKindsRef.current = attachmentKinds;
  const html = useMemo(() => {
    void kindsSignature;
    const safeHtml = renderMarkdownToSafeHtml(
      source,
      repoOwner === undefined || repoName === undefined
        ? undefined
        : { owner: repoOwner, repo: repoName },
      checkboxIndexOffset,
      itemUrl === undefined || attachmentKindsRef.current === undefined
        ? undefined
        : { itemUrl, kinds: attachmentKindsRef.current },
    );
    if (buildImageProxyUrl === undefined) {
      return safeHtml;
    }
    return rewriteGitHubImageSources(safeHtml, buildImageProxyUrl);
  }, [
    source,
    buildImageProxyUrl,
    repoOwner,
    repoName,
    checkboxIndexOffset,
    itemUrl,
    kindsSignature,
  ]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [referenceMounts, setReferenceMounts] = useState<ReferenceMount[]>([]);
  const [codeBlockMounts, setCodeBlockMounts] = useState<CodeBlockMount[]>([]);
  const [inlineCodeMounts, setInlineCodeMounts] = useState<InlineCodeMount[]>(
    [],
  );
  const [imageMounts, setImageMounts] = useState<ImageMount[]>([]);
  const mountMediaReleaseRef = useRef<(() => void) | null>(null);
  const pendingImageMountsRef = useRef<ImageMount[] | null>(null);

  const latestOnCheckboxToggleRef = useRef(onCheckboxToggle);
  useLayoutEffect(() => {
    latestOnCheckboxToggleRef.current = onCheckboxToggle;
  }, [onCheckboxToggle]);
  const isCheckboxToggleHandlerPresent = onCheckboxToggle !== undefined;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    mountMediaReleaseRef.current?.();
    mountMediaReleaseRef.current =
      sharedConsoleRequestPriorityGate.beginForegroundMedia();
    const template = document.createElement('template');
    template.innerHTML = html;
    const retainedVideoSlots = new Map<Element, HTMLVideoElement>();
    template.content.querySelectorAll('video').forEach((video) => {
      const proxyUrl = video.getAttribute('src');
      const retainedVideo =
        proxyUrl === null ? null : lookupRetainedStoredVideo(proxyUrl);
      if (retainedVideo !== null) {
        for (const attribute of video.attributes) {
          if (
            attribute.name !== 'src' &&
            retainedVideo.getAttribute(attribute.name) !== attribute.value
          ) {
            retainedVideo.setAttribute(attribute.name, attribute.value);
          }
        }
        for (const attribute of Array.from(retainedVideo.attributes)) {
          if (attribute.name !== 'src' && !video.hasAttribute(attribute.name)) {
            retainedVideo.removeAttribute(attribute.name);
          }
        }
        const slot = document.createElement('span');
        video.replaceWith(slot);
        retainedVideoSlots.set(slot, retainedVideo);
      }
    });
    container.replaceChildren(template.content);
    const detailBody = container.closest('.console-detail-body');
    const firstVideoSource = detailBody
      ?.querySelector('video')
      ?.getAttribute('src');
    if (firstVideoSource !== null && firstVideoSource !== undefined) {
      const { recordConsoleOpenedItemVideo } =
        require('../../lib/consoleOpenedItemVideoRecord') as typeof import('../../lib/consoleOpenedItemVideoRecord');
      recordConsoleOpenedItemVideo(
        window.localStorage,
        window.location.pathname + window.location.hash,
        firstVideoSource,
      );
    }
    retainedVideoSlots.forEach((retainedVideo, slot) => {
      slot.replaceWith(retainedVideo);
    });
    const foregroundMediaReleases: Array<() => void> = [];
    container.querySelectorAll('video').forEach((displayedVideo) => {
      recordVideoShownWhenLoaded(displayedVideo);
      const releaseForegroundMedia =
        sharedConsoleRequestPriorityGate.beginForegroundMedia();
      const releaseWhenLoaded = (): void => {
        releaseForegroundMedia();
        displayedVideo.removeEventListener('loadeddata', releaseWhenLoaded);
        displayedVideo.removeEventListener('error', releaseWhenLoaded);
      };
      displayedVideo.addEventListener('loadeddata', releaseWhenLoaded, {
        once: true,
      });
      displayedVideo.addEventListener('error', releaseWhenLoaded, {
        once: true,
      });
      if (displayedVideo.readyState >= 2) releaseWhenLoaded();
      foregroundMediaReleases.push(releaseForegroundMedia);
    });
    const nextImageMounts = collectImageMounts(container);
    pendingImageMountsRef.current = nextImageMounts;
    setImageMounts(nextImageMounts);
    setCodeBlockMounts(collectCodeBlockMounts(container));
    setInlineCodeMounts(collectInlineCodeMounts(container));
    setReferenceMounts(
      renderReferenceLink === undefined
        ? []
        : collectReferenceMounts(container),
    );
    const detachCheckboxClickHandlers = attachCheckboxClickHandlers(
      container,
      isCheckboxToggleHandlerPresent
        ? (checkboxIndex, checked) =>
            latestOnCheckboxToggleRef.current?.(checkboxIndex, checked)
        : undefined,
    );
    return () => {
      detachCheckboxClickHandlers();
      foregroundMediaReleases.forEach((release) => {
        release();
      });
      mountMediaReleaseRef.current?.();
      mountMediaReleaseRef.current = null;
    };
  }, [html, renderReferenceLink, isCheckboxToggleHandlerPresent]);

  useLayoutEffect(() => {
    if (imageMounts !== pendingImageMountsRef.current) return;
    pendingImageMountsRef.current = null;
    mountMediaReleaseRef.current?.();
    mountMediaReleaseRef.current = null;
  }, [imageMounts]);

  return (
    <div ref={containerRef} className="console-markdown">
      {codeBlockMounts.map((mount) =>
        createPortal(
          <ConsoleCopyCodeButton code={mount.code} />,
          mount.host,
          mount.key,
        ),
      )}
      {inlineCodeMounts.map((mount) =>
        createPortal(
          <ConsoleInlineCodeCopy code={mount.code} />,
          mount.host,
          mount.key,
        ),
      )}
      {imageMounts.map((mount) =>
        createPortal(
          <ConsoleMarkdownImage
            src={mount.src}
            alt={mount.alt}
            width={mount.width}
            height={mount.height}
          />,
          mount.host,
          mount.key,
        ),
      )}
      {renderReferenceLink !== undefined &&
        referenceMounts.map((mount) =>
          createPortal(
            renderReferenceLink(mount.href, mount.fallbackText),
            mount.host,
            mount.key,
          ),
        )}
    </div>
  );
};

export const ConsoleMarkdownContent = ({
  body,
  deferRendering = false,
  mermaidFrameSource = MERMAID_FRAME_SOURCE,
  mermaidFrameDocument,
  buildImageProxyUrl,
  renderReferenceLink,
  repoContext,
  onCheckboxToggle,
  itemUrl,
  attachmentKinds,
}: ConsoleMarkdownViewProps) => {
  const [isDeferredRenderDue, setIsDeferredRenderDue] =
    useState(!deferRendering);
  useEffect(() => {
    if (!isDeferredRenderDue) {
      setIsDeferredRenderDue(true);
    }
  }, [isDeferredRenderDue]);
  const segments = useMemo(
    () => (isDeferredRenderDue ? splitMarkdownSegments(body) : []),
    [body, isDeferredRenderDue],
  );
  const checkboxIndexOffsets = useMemo(
    () => checkboxIndexOffsetsBySegment(segments),
    [segments],
  );

  if (!isDeferredRenderDue) {
    return <div className="console-markdown-view" />;
  }

  if (body.trim() === '') {
    return <p className="console-markdown-empty">No description provided.</p>;
  }

  return (
    <div className="console-markdown-view">
      {segments.map((segment, segmentIndex) =>
        segment.kind === 'mermaid' ? (
          <ConsoleMermaidDiagram
            key={segment.key}
            code={segment.code}
            frameSource={mermaidFrameSource}
            frameDocument={mermaidFrameDocument}
          />
        ) : (
          <ConsoleMarkdownHtmlBlock
            key={segment.key}
            source={segment.source}
            checkboxIndexOffset={checkboxIndexOffsets[segmentIndex]}
            buildImageProxyUrl={buildImageProxyUrl}
            renderReferenceLink={renderReferenceLink}
            repoContext={repoContext}
            onCheckboxToggle={onCheckboxToggle}
            itemUrl={itemUrl}
            attachmentKinds={attachmentKinds}
          />
        ),
      )}
    </div>
  );
};
