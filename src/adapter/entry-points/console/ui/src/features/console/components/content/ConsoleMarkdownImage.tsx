import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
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
  const attemptRef = useRef(0);
  const [insideLink, setInsideLink] = useState(false);
  statusRef.current = status;

  const startAttempt = useCallback((reset = false) => {
    if (reset) attemptRef.current = 0;
    if (attemptRef.current >= 2) {
      setStatus('failed');
      return;
    }
    attemptRef.current += 1;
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
    const image = imageRef.current;
    if (image?.complete === true && image.naturalWidth > 0) {
      setStatus('loaded');
    }
    setInsideLink(anchorRef.current?.parentElement?.closest('a') != null);
  }, []);

  const opensInNewTab = status === 'loaded' && !insideLink;

  return (
    <>
      {status !== 'loaded' && (
        <ConsoleMarkdownImageFrame
          status={status}
          src={src}
          alt={alt}
          onRetry={() => startAttempt(true)}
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
          src={src}
          alt={alt}
          width={width ?? undefined}
          height={height ?? undefined}
          hidden={status !== 'loaded'}
          onLoad={() => setStatus('loaded')}
          onError={() => setStatus('failed')}
        />
      </a>
    </>
  );
};
