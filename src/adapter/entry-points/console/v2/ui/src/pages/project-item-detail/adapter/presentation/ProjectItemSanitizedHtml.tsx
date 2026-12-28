import { type RefObject, useLayoutEffect, useRef } from 'react';

export type ProjectItemSanitizedHtmlProps = {
  html: string;
  className: string;
  style?: React.CSSProperties;
  tagName?: 'div' | 'span';
};

export const ProjectItemSanitizedHtml = ({
  html,
  className,
  style,
  tagName = 'div',
}: ProjectItemSanitizedHtmlProps) => {
  const hostRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (host === null) {
      return;
    }
    const template = document.createElement('template');
    template.innerHTML = html;
    host.replaceChildren(template.content.cloneNode(true));
  }, [html]);
  if (tagName === 'span') {
    return (
      <span
        className={className}
        ref={hostRef as RefObject<HTMLSpanElement>}
        style={style}
      />
    );
  }
  return (
    <div
      className={className}
      ref={hostRef as RefObject<HTMLDivElement>}
      style={style}
    />
  );
};
