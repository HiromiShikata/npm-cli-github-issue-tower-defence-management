import type { ConsoleUnwrittenOperation } from '../../lib/consoleApi';

const issueLinkOf = (issueUrl: string | null) => {
  const match = issueUrl?.match(
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)(?:[/?#]|$)/,
  );
  return match
    ? { href: issueUrl ?? '', label: `${match[1]} #${match[2]}` }
    : null;
};

export const ConsoleUnwrittenOperationsBar = ({
  operations,
}: {
  operations: ConsoleUnwrittenOperation[];
}) => {
  if (operations.length === 0) return null;
  return (
    <section
      className="console-offline-bar"
      data-state="held"
      aria-label="未送信"
    >
      <div className="console-offline-bar-summary" role="status">
        <span>未送信</span> <span>{operations.length}</span>
      </div>
      <ul className="console-offline-bar-list">
        {operations.map(({ id, issueUrl }) => {
          const link = issueLinkOf(issueUrl);
          return (
            <li key={id} className="console-offline-bar-row">
              {link === null ? id : <a href={link.href}>{link.label}</a>}
            </li>
          );
        })}
      </ul>
    </section>
  );
};
