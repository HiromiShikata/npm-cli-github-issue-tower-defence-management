export type ProjectItemReferenceLinkProps = {
  href: string;
  fallbackText: string;
  number: number;
  title: string | null;
};

export const ProjectItemReferenceLink = ({
  href,
  fallbackText,
  number,
  title,
}: ProjectItemReferenceLinkProps) =>
  title === null ? (
    <a
      className="console-markdown-reference console-markdown-reference-plain"
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      {fallbackText}
    </a>
  ) : (
    <a
      className="console-markdown-reference"
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      <span className="console-markdown-reference-title">{title}</span>
      <span className="console-markdown-reference-number">#{number}</span>
    </a>
  );
