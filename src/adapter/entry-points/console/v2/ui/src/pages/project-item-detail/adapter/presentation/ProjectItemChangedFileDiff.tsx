import { Fragment, useState } from 'react';
import type { PendingReviewComment } from '../../../../domain/ReviewCommentOverlay';
import {
  parseUnifiedDiff,
  reviewCommentTargetOf,
} from '../../../../domain/UnifiedDiff';

export type { PendingReviewComment } from '../../../../domain/ReviewCommentOverlay';

type Props = {
  path: string;
  patch: string | null;
  pendingReviewComments: PendingReviewComment[];
  onAddReviewComment: (target: {
    path: string;
    line: number;
    side: 'LEFT' | 'RIGHT';
    body: string;
  }) => Promise<void>;
};

export const ProjectItemChangedFileDiff = ({
  path,
  patch,
  pendingReviewComments,
  onAddReviewComment,
}: Props) => {
  const [composer, setComposer] = useState<{
    line: number;
    side: 'LEFT' | 'RIGHT';
  } | null>(null);
  const [body, setBody] = useState('');
  const rows = parseUnifiedDiff(patch);
  const submit = async () => {
    if (!composer || body.trim().length === 0) return;
    await onAddReviewComment({ ...composer, path, body: body.trim() });
    setBody('');
    setComposer(null);
  };
  return (
    <table className="console-file-diff-table">
      <tbody>
        {rows.map((row) => {
          const rowKey = `${row.kind}:${row.oldLineNumber ?? ''}:${row.newLineNumber ?? ''}:${row.text}`;
          const target = reviewCommentTargetOf(row);
          const pending = target
            ? pendingReviewComments.filter(
                (comment) =>
                  (comment.path === undefined || comment.path === path) &&
                  comment.line === target.line &&
                  comment.side === target.side,
              )
            : [];
          return (
            <Fragment key={rowKey}>
              <tr
                className={`console-file-diff-line console-file-diff-line-${row.kind}`}
                key={`${rowKey}:line`}
              >
                <td className="console-file-diff-comment-cell">
                  {target ? (
                    <button
                      type="button"
                      className="console-file-diff-comment-button"
                      aria-label={`Comment on line ${target.line} (${target.side})`}
                      onClick={() => {
                        setComposer(target);
                        setBody('');
                      }}
                    >
                      +
                    </button>
                  ) : null}
                </td>
                <td>{row.oldLineNumber ?? ''}</td>
                <td>{row.newLineNumber ?? ''}</td>
                <td>{row.text}</td>
              </tr>
              {pending.map((comment) => (
                <tr
                  className="console-file-review-comment"
                  key={comment.operationId}
                >
                  <td colSpan={4}>{comment.body}</td>
                </tr>
              ))}
              {composer &&
              target &&
              composer.line === target.line &&
              composer.side === target.side ? (
                <tr
                  className="console-file-review-composer"
                  key={`${rowKey}:composer`}
                >
                  <td colSpan={4}>
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                      }}
                    >
                      <textarea
                        aria-label="Review comment"
                        value={body}
                        onChange={(event) => setBody(event.target.value)}
                        onInput={(event) => setBody(event.currentTarget.value)}
                      />
                      <button type="submit" disabled={body.trim().length === 0}>
                        Comment
                      </button>
                      <button type="button" onClick={() => setComposer(null)}>
                        Cancel
                      </button>
                    </form>
                  </td>
                </tr>
              ) : null}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
};
