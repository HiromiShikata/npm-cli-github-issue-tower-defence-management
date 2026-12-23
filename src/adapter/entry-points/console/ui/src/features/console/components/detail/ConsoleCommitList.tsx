import type { ConsoleCommit } from '../../logic/types';
import { ConsoleRelativeTime } from '../common/ConsoleRelativeTime';

export type ConsoleCommitListProps = {
  commits: ConsoleCommit[];
  isLoading: boolean;
  error: string | null;
  now?: number;
};

const shortSha = (sha: string): string => sha.slice(0, 7);

const firstLine = (message: string): string => message.split('\n')[0];

export const ConsoleCommitList = ({
  commits,
  isLoading,
  error,
  now,
}: ConsoleCommitListProps) => {
  if (error !== null) {
    return (
      <p className="console-commits-notloaded" title={error}>
        Not loaded. Fetch failed.
      </p>
    );
  }

  if (isLoading) {
    return <p className="console-commits-loading">Loading commits...</p>;
  }

  if (commits.length === 0) {
    return <p className="console-commits-empty">No commits.</p>;
  }

  return (
    <ul className="console-commits">
      {commits.map((commit) => (
        <li key={commit.sha} className="console-commit">
          <span className="console-commit-message">
            {firstLine(commit.message)}
          </span>
          <span className="console-commit-sha">{shortSha(commit.sha)}</span>
          <span className="console-commit-author">{commit.author}</span>
          <span className="console-commit-time">
            <ConsoleRelativeTime iso={commit.authoredAt} now={now} />
          </span>
        </li>
      ))}
    </ul>
  );
};
