import { useLayoutEffect, useRef } from 'react';

export type ProjectItemSanitizedHtmlProps = {
  html: string;
  className: string;
  style?: React.CSSProperties;
};

export const ProjectItemSanitizedHtml = ({
  html,
  className,
  style,
}: ProjectItemSanitizedHtmlProps) => {
  const hostRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (host === null) {
      return;
    }
    const template = document.createElement('template');
    template.innerHTML = html;
    host.replaceChildren(template.content.cloneNode(true));
  }, [html]);
  return <div className={className} ref={hostRef} style={style} />;
};
