import { formatCrossReferenceLabel } from '../../logic/commentCrossReferences';
import type {
  ConsoleCrossReference,
  ConsoleCrossReferenceSource,
} from '../../logic/types';
import { ConsoleRelativeTime } from '../common/ConsoleRelativeTime';

export type CrossReferenceIconKind =
  | 'open-issue'
  | 'completed-issue'
  | 'not-planned-issue'
  | 'open-pull-request'
  | 'merged-pull-request'
  | 'closed-pull-request';

export const crossReferenceIconKind = (
  source: ConsoleCrossReferenceSource,
): CrossReferenceIconKind => {
  if (source.kind === 'pull_request') {
    if (source.state === 'merged') return 'merged-pull-request';
    if (source.state === 'open') return 'open-pull-request';
    return 'closed-pull-request';
  }
  if (source.state === 'open') return 'open-issue';
  return source.stateReason === 'completed'
    ? 'completed-issue'
    : 'not-planned-issue';
};

const ICON_COLOR_BY_KIND: Record<CrossReferenceIconKind, string> = {
  'open-issue': '#1a7f37',
  'completed-issue': '#8250df',
  'not-planned-issue': '#656d76',
  'open-pull-request': '#1a7f37',
  'merged-pull-request': '#8250df',
  'closed-pull-request': '#cf222e',
};

const CrossReferenceIcon = ({ kind }: { kind: CrossReferenceIconKind }) => {
  const color = ICON_COLOR_BY_KIND[kind];
  return (
    <svg
      aria-hidden="true"
      className="console-cross-reference-icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke={color}
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {kind === 'open-issue' && <circle cx="8" cy="8" r="6" />}
      {kind === 'completed-issue' && (
        <>
          <circle cx="8" cy="8" r="6.5" fill={color} />
          <path d="M5 8.2l2.1 2.1L11 6.3" stroke="#fff" />
        </>
      )}
      {kind === 'not-planned-issue' && (
        <>
          <circle cx="8" cy="8" r="6" />
          <path d="M5.5 10.5l5-5" />
        </>
      )}
      {(kind === 'open-pull-request' ||
        kind === 'merged-pull-request' ||
        kind === 'closed-pull-request') && (
        <>
          <circle cx="4" cy="3.5" r="1.8" />
          <circle cx="4" cy="12.5" r="1.8" />
          <circle cx="12" cy="12.5" r="1.8" />
          <path d="M4 5.3v5.4" />
          <path d="M12 10.7V6a2 2 0 0 0-2-2H7" />
          {kind === 'closed-pull-request' && <path d="M6.2 5.6l3 3" />}
        </>
      )}
    </svg>
  );
};

export type ConsoleCrossReferenceListProps = {
  references: ConsoleCrossReference[];
  currentNameWithOwner: string;
  now?: number;
};

export const ConsoleCrossReferenceList = ({
  references,
  currentNameWithOwner,
  now,
}: ConsoleCrossReferenceListProps) => {
  if (references.length === 0) {
    return null;
  }
  return (
    <ul className="console-cross-reference-list">
      {references.map((reference) => (
        <li
          key={`${reference.source.url}@${reference.referencedAt}`}
          className="console-cross-reference-item"
        >
          <a
            href={reference.source.url}
            className="console-cross-reference-link"
            target="_blank"
            rel="noopener noreferrer"
          >
            <CrossReferenceIcon
              kind={crossReferenceIconKind(reference.source)}
            />
            <span className="console-cross-reference-label">
              {formatCrossReferenceLabel(
                reference.source,
                currentNameWithOwner,
              )}
            </span>
            <span className="console-cross-reference-title">
              {reference.source.title}
            </span>
            <time
              className="console-cross-reference-time"
              dateTime={reference.referencedAt}
            >
              <ConsoleRelativeTime iso={reference.referencedAt} now={now} />
            </time>
          </a>
        </li>
      ))}
    </ul>
  );
};
