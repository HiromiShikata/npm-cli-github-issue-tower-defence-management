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

  useLayoutEffect(() => {
    const image = imageRef.current;
    if (image?.complete === true && image.naturalWidth > 0) {
      setStatus('loaded');
    }
  }, []);

  return (
    <>
      {status !== 'loaded' && (
        <ConsoleMarkdownImageFrame status={status} src={src} alt={alt} />
      )}
      <img
        ref={imageRef}
        src={src}
        alt={alt}
        hidden={status !== 'loaded'}
        onLoad={() => setStatus('loaded')}
        onError={() => setStatus('failed')}
      />
    </>
  );
};
