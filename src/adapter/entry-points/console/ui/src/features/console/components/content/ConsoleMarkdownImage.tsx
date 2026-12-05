import { useLayoutEffect, useRef, useState } from 'react';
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
  const [insideLink, setInsideLink] = useState(false);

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
        <ConsoleMarkdownImageFrame status={status} src={src} alt={alt} />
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
