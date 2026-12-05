import { useLayoutEffect, useRef, useState } from 'react';
import { ConsoleMarkdownImageFrame } from './ConsoleMarkdownImageFrame';

export type ConsoleMarkdownImageProps = {
  src: string;
  alt: string;
};

type ConsoleMarkdownImageStatus = 'loading' | 'loaded' | 'failed';

export const ConsoleMarkdownImage = ({
  src,
  alt,
}: ConsoleMarkdownImageProps) => {
  const imageRef = useRef<HTMLImageElement>(null);
  const [status, setStatus] = useState<ConsoleMarkdownImageStatus>('loading');
  const [hasAncestorLink, setHasAncestorLink] = useState(false);
  const [ancestorChecked, setAncestorChecked] = useState(false);

  useLayoutEffect(() => {
    const image = imageRef.current;
    if (image?.complete === true && image.naturalWidth > 0) {
      setStatus('loaded');
    }
  }, []);
  useLayoutEffect(() => {
    const image = imageRef.current;
    setHasAncestorLink(image?.parentElement?.closest('a') !== null);
    setAncestorChecked(true);
  }, []);

  const image = (
    <img
      ref={imageRef}
      src={src}
      alt={alt}
      hidden={status !== 'loaded'}
      onLoad={() => setStatus('loaded')}
      onError={() => setStatus('failed')}
    />
  );
  return (
    <>
      {status !== 'loaded' && (
        <ConsoleMarkdownImageFrame status={status} src={src} alt={alt} />
      )}
      {!ancestorChecked || hasAncestorLink ? (
        image
      ) : (
        <a
          href={status === 'loaded' ? src : undefined}
          target={status === 'loaded' ? '_blank' : undefined}
          rel={status === 'loaded' ? 'noopener noreferrer' : undefined}
        >
          {image}
        </a>
      )}
    </>
  );
};
