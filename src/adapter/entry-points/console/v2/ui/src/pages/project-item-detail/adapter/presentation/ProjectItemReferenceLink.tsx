export type ProjectItemReferenceLinkProps = {
  href: string;
  fallbackText: string;
  number: number;
  title: string | null;
};

// An issue or pull request reference. With a known title it shows the title and
// the number; otherwise it shows the text as written.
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
