import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { recordClientDiagnostic } from '../../lib/clientDiagnostics';
import {
  hasStoredImageCopy,
  hasStoredImageCopySynchronously,
} from '../../lib/consoleImagePrefetch';
import { sharedConsoleRequestPriorityGate } from '../../lib/consoleRequestPriorityGate';
import { CONSOLE_MARKDOWN_IMAGE_PLACEHOLDER_DELAY_MS } from '../../lib/consoleTimings';
import { ConsoleMarkdownImageFrame } from './ConsoleMarkdownImageFrame';

export type ConsoleMarkdownImageProps = {
  src: string;
  alt: string;
  width: string | null;
  height: string | null;
};

type ConsoleMarkdownImageStatus = 'loading' | 'loaded' | 'failed';

export const ConsoleMarkdownImage = ({
  src,
  alt,
  width,
  height,
}: ConsoleMarkdownImageProps) => {
  const imageRef = useRef<HTMLImageElement>(null);
  const anchorRef = useRef<HTMLAnchorElement>(null);
  const [status, setStatus] = useState<ConsoleMarkdownImageStatus>('loading');
  const statusRef = useRef<ConsoleMarkdownImageStatus>('loading');
  const [attempt, setAttempt] = useState(0);
  const attemptRef = useRef(0);
  const [insideLink, setInsideLink] = useState(false);
  const [isPlaceholderDue, setIsPlaceholderDue] = useState(false);
  const foregroundMediaReleaseRef = useRef<(() => void) | null>(null);
  const [hasStoredCopy, setHasStoredCopy] = useState<boolean | null>(() =>
    hasStoredImageCopySynchronously(src) ? true : null,
  );
  const mountedAtRef = useRef(performance.now());
  const cacheHitRef = useRef<Promise<boolean> | null>(null);
  const isShownRecordedRef = useRef(false);
  statusRef.current = status;

  useEffect(() => {
    let isCurrent = true;
    setHasStoredCopy(hasStoredImageCopySynchronously(src) ? true : null);
    const storedCopy = hasStoredImageCopy(src);
    cacheHitRef.current = storedCopy;
    void storedCopy.then((hit) => {
      if (isCurrent) setHasStoredCopy(hit);
    });
    return () => {
      isCurrent = false;
    };
  }, [src]);

  useEffect(() => {
    if (status === 'loaded') {
      if (isShownRecordedRef.current) return;
      isShownRecordedRef.current = true;
      const elapsedMs = Math.round(performance.now() - mountedAtRef.current);
      void (cacheHitRef.current ?? Promise.resolve(false)).then((cacheHit) => {
        recordClientDiagnostic({
          type: 'media_shown',
          mediaKind: 'image',
          cacheHit,
          elapsedMs,
        });
      });
    }
  }, [status]);

  useEffect(() => {
    if (status !== 'loading') {
      setIsPlaceholderDue(false);
      return undefined;
    }
    const timeoutId = window.setTimeout(() => {
      setIsPlaceholderDue(true);
    }, CONSOLE_MARKDOWN_IMAGE_PLACEHOLDER_DELAY_MS);
    return () => window.clearTimeout(timeoutId);
  }, [status]);

  const startAttempt = useCallback((reset = false) => {
    const currentAttempt = attemptRef.current;
    const nextAttempt = reset ? 1 : currentAttempt + 1;
    if (nextAttempt > 2) {
      setAttempt(currentAttempt);
      setStatus('failed');
      return;
    }
    attemptRef.current = nextAttempt;
    setAttempt(nextAttempt);
    setStatus('loading');
  }, []);

  useEffect(() => {
    if (status !== 'loading') return undefined;
    const timeoutId = window.setInterval(() => {
      startAttempt();
    }, 30000);
    return () => window.clearInterval(timeoutId);
  }, [status, startAttempt]);

  useEffect(() => {
    const handleOnline = () => {
      if (statusRef.current === 'failed' || statusRef.current === 'loading') {
        flushSync(() => {
          startAttempt(true);
          setStatus('loading');
        });
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [startAttempt]);

  useLayoutEffect(() => {
    foregroundMediaReleaseRef.current =
      sharedConsoleRequestPriorityGate.beginForegroundMedia();
    const image = imageRef.current;
    image?.setAttribute('data-console-foreground-media', 'true');
    if (image?.complete === true && image.naturalWidth > 0) {
      foregroundMediaReleaseRef.current?.();
      foregroundMediaReleaseRef.current = null;
      image.removeAttribute('data-console-foreground-media');
      setStatus('loaded');
    }
    setInsideLink(anchorRef.current?.parentElement?.closest('a') != null);
    return () => {
      foregroundMediaReleaseRef.current?.();
      foregroundMediaReleaseRef.current = null;
    };
  }, []);

  const releaseForegroundMedia = (): void => {
    foregroundMediaReleaseRef.current?.();
    foregroundMediaReleaseRef.current = null;
    imageRef.current?.removeAttribute('data-console-foreground-media');
  };

  const opensInNewTab = status === 'loaded' && !insideLink;
  const requestedSrc =
    attempt === 0
      ? src
      : `${src}${src.includes('?') ? '&' : '?'}attempt=${attempt}`;

  return (
    <>
      {(status === 'failed' ||
        (status === 'loading' &&
          (hasStoredCopy !== true ||
            (hasStoredCopy === true && isPlaceholderDue)))) && (
        <ConsoleMarkdownImageFrame
          status={status}
          src={src}
          alt={alt}
          onRetry={() => startAttempt(attemptRef.current >= 2)}
        />
      )}
      <a
        ref={anchorRef}
        href={opensInNewTab ? src : undefined}
        target={opensInNewTab ? '_blank' : undefined}
        rel={opensInNewTab ? 'noopener noreferrer' : undefined}
      >
        <img
          ref={imageRef}
          src={requestedSrc}
          alt={alt}
          width={width ?? undefined}
          height={height ?? undefined}
          fetchPriority="high"
          loading="eager"
          hidden={status !== 'loaded'}
          onLoad={() => {
            releaseForegroundMedia();
            setStatus('loaded');
          }}
          onError={() => {
            releaseForegroundMedia();
            setStatus('failed');
          }}
        />
      </a>
    </>
  );
};
