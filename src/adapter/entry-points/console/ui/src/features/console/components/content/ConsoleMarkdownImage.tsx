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
  consoleImageFailureOf,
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
  onLoaded?: () => void;
};

type ConsoleMarkdownImageStatus = 'loading' | 'loaded' | 'failed';

const MEDIA_RETRY_BASE_DELAY_MS = 1000;
const MEDIA_RETRY_MAX_DELAY_MS = 8000;
const PERSISTENT_FAILURE_DELAY_MS = 10 * 60 * 1000;
const STRUCTURAL_FAILURE_CAUSES = new Set([
  'not_found',
  'unsupported_format',
  'forbidden',
  'authentication',
]);

export const ConsoleMarkdownImage = ({
  src,
  alt,
  width,
  height,
  onLoaded,
}: ConsoleMarkdownImageProps) => {
  const imageRef = useRef<HTMLImageElement>(null);
  const anchorRef = useRef<HTMLAnchorElement>(null);
  const [status, setStatus] = useState<ConsoleMarkdownImageStatus>('loading');
  const statusRef = useRef<ConsoleMarkdownImageStatus>('loading');
  const [attempt, setAttempt] = useState(0);
  const attemptRef = useRef(0);
  const failureCauseRef = useRef<string | null>(null);
  const reachableFailureCountRef = useRef(0);
  const failureDiagnosticRecordedRef = useRef(false);
  const failureStartedAtRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const persistentFailureTimerRef = useRef<number | null>(null);
  const [insideLink, setInsideLink] = useState(false);
  const [isPlaceholderDue, setIsPlaceholderDue] = useState(false);
  const foregroundMediaReleaseRef = useRef<(() => void) | null>(null);
  const onLoadedRef = useRef(onLoaded);
  const mountedAtEpochRef = useRef(Date.now());
  const [hasStoredCopy, setHasStoredCopy] = useState<boolean | null>(() =>
    hasStoredImageCopySynchronously(src) ? true : null,
  );
  const mountedAtRef = useRef(performance.now());
  const cacheHitRef = useRef<Promise<boolean> | null>(null);
  const isShownRecordedRef = useRef(false);
  statusRef.current = status;
  onLoadedRef.current = onLoaded;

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

  const startAttempt = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    const currentAttempt = attemptRef.current;
    const nextAttempt = currentAttempt + 1;
    attemptRef.current = nextAttempt;
    setAttempt(nextAttempt);
    setStatus('loading');
  }, []);

  const scheduleRetry = useCallback(() => {
    if (retryTimerRef.current !== null) return;
    const retryNumber = Math.max(1, reachableFailureCountRef.current);
    const delay = Math.min(
      MEDIA_RETRY_MAX_DELAY_MS,
      MEDIA_RETRY_BASE_DELAY_MS * 2 ** (retryNumber - 1),
    );
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      startAttempt();
    }, delay);
  }, [startAttempt]);

  useEffect(() => {
    if (status !== 'loading') {
      setIsPlaceholderDue(false);
      return undefined;
    }
    const timeoutId = window.setTimeout(() => {
      setIsPlaceholderDue(true);
      const online = navigator.onLine;
      if (!online) return;
      const failure = consoleImageFailureOf?.(src);
      const cause = failure === undefined ? 'timeout' : failure.cause;
      if (
        failureStartedAtRef.current === null ||
        failureCauseRef.current !== cause
      ) {
        if (persistentFailureTimerRef.current !== null) {
          window.clearTimeout(persistentFailureTimerRef.current);
        }
        failureCauseRef.current = cause;
        reachableFailureCountRef.current = 0;
        failureDiagnosticRecordedRef.current = false;
        failureStartedAtRef.current =
          cause === 'timeout' ? mountedAtEpochRef.current : Date.now();
        persistentFailureTimerRef.current = window.setTimeout(
          () => {
            persistentFailureTimerRef.current = null;
            if (!failureDiagnosticRecordedRef.current) {
              failureDiagnosticRecordedRef.current = true;
              recordClientDiagnostic({
                type: 'media_load_failed',
                mediaKind: 'image',
                cause: cause ?? 'client_error',
                httpStatus: failure?.httpStatus,
                attempts: reachableFailureCountRef.current,
                online: true,
                failureDurationMs: PERSISTENT_FAILURE_DELAY_MS,
              });
            }
            setStatus('failed');
          },
          cause === 'timeout'
            ? PERSISTENT_FAILURE_DELAY_MS -
                CONSOLE_MARKDOWN_IMAGE_PLACEHOLDER_DELAY_MS
            : Math.max(
                0,
                failureStartedAtRef.current +
                  PERSISTENT_FAILURE_DELAY_MS -
                  Date.now(),
              ),
        );
      }
      reachableFailureCountRef.current += 1;
      scheduleRetry();
      if (
        failureStartedAtRef.current !== null &&
        Date.now() - failureStartedAtRef.current >= PERSISTENT_FAILURE_DELAY_MS
      ) {
        setStatus('failed');
      }
    }, CONSOLE_MARKDOWN_IMAGE_PLACEHOLDER_DELAY_MS);
    return () => window.clearTimeout(timeoutId);
  }, [scheduleRetry, src, status]);

  useEffect(
    () => () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
      }
      if (persistentFailureTimerRef.current !== null) {
        window.clearTimeout(persistentFailureTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    const handleOnline = () => {
      if (statusRef.current === 'failed' || statusRef.current === 'loading') {
        flushSync(() => {
          startAttempt();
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
    if (image?.complete === true && image.naturalWidth > 0) {
      onLoadedRef.current?.();
      foregroundMediaReleaseRef.current?.();
      foregroundMediaReleaseRef.current = null;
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
          onRetry={() => startAttempt()}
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
            onLoaded?.();
            releaseForegroundMedia();
            reachableFailureCountRef.current = 0;
            failureCauseRef.current = null;
            failureDiagnosticRecordedRef.current = false;
            failureStartedAtRef.current = null;
            if (persistentFailureTimerRef.current !== null) {
              window.clearTimeout(persistentFailureTimerRef.current);
              persistentFailureTimerRef.current = null;
            }
            if (retryTimerRef.current !== null) {
              window.clearTimeout(retryTimerRef.current);
              retryTimerRef.current = null;
            }
            setStatus('loaded');
          }}
          onError={() => {
            releaseForegroundMedia();
            const online = navigator.onLine;
            const failure = consoleImageFailureOf?.(src);
            const cause = failure?.cause ?? null;
            if (!online) {
              failureCauseRef.current = 'network_unreachable';
              reachableFailureCountRef.current = 0;
              failureDiagnosticRecordedRef.current = false;
              recordClientDiagnostic({
                type: 'media_load_failed',
                mediaKind: 'image',
                cause: 'network_unreachable',
                attempts: 0,
                online: false,
              });
              return;
            }
            if (
              failureStartedAtRef.current === null ||
              failureCauseRef.current !== cause
            ) {
              failureCauseRef.current = cause;
              reachableFailureCountRef.current = 0;
              failureDiagnosticRecordedRef.current = false;
              failureStartedAtRef.current = Date.now();
            }
            reachableFailureCountRef.current += 1;
            const attempts = reachableFailureCountRef.current;
            const isStructuralFailure =
              cause !== null && STRUCTURAL_FAILURE_CAUSES.has(cause);
            scheduleRetry();
            const isPersistentRecoverableFailure =
              cause !== 'network_unreachable' &&
              failureStartedAtRef.current !== null &&
              Date.now() - failureStartedAtRef.current >=
                PERSISTENT_FAILURE_DELAY_MS;
            if (
              (isStructuralFailure && attempts >= 5) ||
              (attempts >= 5 && isPersistentRecoverableFailure)
            ) {
              setStatus('failed');
              if (!failureDiagnosticRecordedRef.current) {
                failureDiagnosticRecordedRef.current = true;
                recordClientDiagnostic({
                  type: 'media_load_failed',
                  mediaKind: 'image',
                  cause: cause ?? 'client_error',
                  httpStatus: failure?.httpStatus,
                  attempts,
                  online: true,
                  failureDurationMs:
                    failureStartedAtRef.current === null
                      ? 0
                      : Math.min(
                          2_592_000_000,
                          Math.max(
                            0,
                            Math.round(
                              Date.now() - failureStartedAtRef.current,
                            ),
                          ),
                        ),
                });
              }
            }
          }}
        />
      </a>
    </>
  );
};
