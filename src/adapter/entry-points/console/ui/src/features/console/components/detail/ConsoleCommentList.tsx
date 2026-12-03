import { useEffect, useMemo, useRef, useState } from 'react';
import { stripConsoleElapsedTimeLine } from '../../../../../../consoleElapsedTimeComment';
import type { ImageProxyUrlBuilder } from '../../lib/imageProxy';
import type { ConsoleRepoContext } from '../../lib/markdown';
import {
  loadCommentExpandedKeys,
  saveCommentExpandedKeys,
} from '../../logic/commentExpandedStorage';
import { formatRelativeTime } from '../../logic/relativeTime';
import type {
  ConsoleComment,
  ConsoleFieldOption,
  ConsoleStoryEntry,
} from '../../logic/types';
import type {
  ConsoleCheckboxToggleHandler,
  ConsoleReferenceLinkRenderer,
} from '../content/ConsoleMarkdownContent';
import { ConsoleMarkdownContent } from '../content/ConsoleMarkdownContent';
import type { IssueCreateParams } from '../layout/IssueCreateModalDialog';
import { IssueCreateModalDialog } from '../layout/IssueCreateModalDialog';

const formatAsBlockquote = (body: string): string =>
  body
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

const extractFirstLine = (body: string): string =>
  stripConsoleElapsedTimeLine(body)
    .split('\n')
    .find((line) => line.trim() !== '') ?? '';

const buildCommentKey = (comment: ConsoleComment): string =>
  `${comment.author}:${comment.createdAt}:${comment.body}`;

const COMMENT_REVEAL_STEP = 3;

const getCommentKeysToReveal = (
  comments: ConsoleComment[],
  expandedKeys: Set<string>,
): string[] =>
  [...comments]
    .reverse()
    .map(buildCommentKey)
    .filter((key) => !expandedKeys.has(key))
    .slice(0, COMMENT_REVEAL_STEP);

type ConsoleCommentBodyExpandedProps = {
  comment: ConsoleComment;
  buildImageProxyUrl?: ImageProxyUrlBuilder;
  renderReferenceLink?: ConsoleReferenceLinkRenderer;
  repoContext?: ConsoleRepoContext;
  onCommentCheckboxToggle?: (
    comment: ConsoleComment,
    checkboxIndex: number,
  ) => void;
};

const ConsoleCommentBodyExpanded = ({
  comment,
  buildImageProxyUrl,
  renderReferenceLink,
  repoContext,
  onCommentCheckboxToggle,
}: ConsoleCommentBodyExpandedProps) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = (e: Event) => e.stopPropagation();
    el.addEventListener('click', stop);
    return () => el.removeEventListener('click', stop);
  }, []);
  const onCheckboxToggle = useMemo<ConsoleCheckboxToggleHandler | undefined>(
    () =>
      onCommentCheckboxToggle !== undefined
        ? (checkboxIndex: number) =>
            onCommentCheckboxToggle(comment, checkboxIndex)
        : undefined,
    [comment, onCommentCheckboxToggle],
  );
  return (
    <div ref={ref} className="console-comment-body-expanded">
      <ConsoleMarkdownContent
        body={comment.body}
        buildImageProxyUrl={buildImageProxyUrl}
        renderReferenceLink={renderReferenceLink}
        repoContext={repoContext}
        onCheckboxToggle={onCheckboxToggle}
      />
    </div>
  );
};

export type ConsoleCommentListProps = {
  comments: ConsoleComment[];
  isLoading: boolean;
  error: string | null;
  now: number;
  buildImageProxyUrl?: ImageProxyUrlBuilder;
  renderReferenceLink?: ConsoleReferenceLinkRenderer;
  repoContext?: ConsoleRepoContext;
  persistenceKey?: string | null;
  issueUrl?: string;
  issueTitle?: string;
  storyEntries?: ConsoleStoryEntry[];
  agentOptions?: ConsoleFieldOption[];
  onCreateIssueFromComment?: {
    onSubmitProject: (params: IssueCreateParams) => Promise<void>;
    onSubmitWorkflow: (params: IssueCreateParams) => Promise<void>;
  };
  onCommentCheckboxToggle?: (
    comment: ConsoleComment,
    checkboxIndex: number,
  ) => void;
};

export const ConsoleCommentList = ({
  comments,
  isLoading,
  error,
  now,
  buildImageProxyUrl,
  renderReferenceLink,
  repoContext,
  persistenceKey = null,
  issueUrl,
  issueTitle,
  storyEntries,
  agentOptions,
  onCreateIssueFromComment,
  onCommentCheckboxToggle,
}: ConsoleCommentListProps) => {
  const [pendingComment, setPendingComment] = useState<ConsoleComment | null>(
    null,
  );
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() =>
    persistenceKey != null
      ? loadCommentExpandedKeys(persistenceKey)
      : new Set(),
  );

  const latestComment = [...comments]
    .reverse()
    .find(
      (comment) => stripConsoleElapsedTimeLine(comment.body).trim().length > 0,
    );
  const latestKey =
    latestComment === undefined ? null : buildCommentKey(latestComment);

  useEffect(() => {
    if (latestKey === null) return;
    setExpandedKeys((prev) => new Set([...prev, latestKey]));
  }, [latestKey]);

  useEffect(() => {
    if (persistenceKey == null) return;
    saveCommentExpandedKeys(persistenceKey, expandedKeys);
  }, [persistenceKey, expandedKeys]);

  const toggleExpanded = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  if (error !== null) {
    return <p className="console-comment-notloaded">Not loaded.</p>;
  }

  if (isLoading) {
    return <p className="console-comment-loading">Loading comments...</p>;
  }

  if (comments.length === 0) {
    return <p className="console-comment-empty">No comments.</p>;
  }

  const isSummaryMode = comments.length > 1;
  const commentKeysToReveal = getCommentKeysToReveal(comments, expandedKeys);

  return (
    <div className="console-comment-list">
      {isSummaryMode && commentKeysToReveal.length > 0 && (
        <button
          type="button"
          className="console-comment-show-all"
          onClick={() => {
            setExpandedKeys((prev) => {
              const next = new Set(prev);
              getCommentKeysToReveal(comments, prev).forEach((key) => {
                next.add(key);
              });
              return next;
            });
          }}
        >
          {`Show ${commentKeysToReveal.length} more`}
        </button>
      )}
      {comments.map((comment) => {
        const key = buildCommentKey(comment);
        const isExpanded = expandedKeys.has(key);
        return (
          <article
            key={key}
            className={`console-comment${isExpanded ? ' is-expanded' : isSummaryMode ? ' console-comment--expandable' : ''}`}
          >
            <button
              type="button"
              className="console-comment-toggle"
              onClick={() => toggleExpanded(key)}
              aria-expanded={isExpanded}
            >
              <span className="console-comment-author">{comment.author}</span>
              <span className="console-comment-time">
                {formatRelativeTime(comment.createdAt, now)}
              </span>
              {!isExpanded && (
                <span className="console-comment-body-preview">
                  {extractFirstLine(comment.body)}
                </span>
              )}
            </button>
            {onCreateIssueFromComment !== undefined && (
              <button
                type="button"
                className="console-comment-create-workflow-issue"
                onClick={(e) => {
                  e.stopPropagation();
                  setPendingComment(comment);
                }}
                title="Create workflow improvement issue from this comment"
              >
                +
              </button>
            )}
            {isExpanded && (
              <ConsoleCommentBodyExpanded
                comment={comment}
                buildImageProxyUrl={buildImageProxyUrl}
                renderReferenceLink={renderReferenceLink}
                repoContext={repoContext}
                onCommentCheckboxToggle={onCommentCheckboxToggle}
              />
            )}
          </article>
        );
      })}
      {pendingComment !== null && onCreateIssueFromComment !== undefined && (
        <IssueCreateModalDialog
          storyEntries={storyEntries ?? []}
          agentOptions={agentOptions ?? []}
          initialDestination="workflow"
          onSubmitProject={onCreateIssueFromComment.onSubmitProject}
          onSubmitWorkflow={onCreateIssueFromComment.onSubmitWorkflow}
          onClose={() => setPendingComment(null)}
          initialDraft={{
            title: '',
            body: (() => {
              const commentBlockquote = formatAsBlockquote(pendingComment.body);
              if (issueUrl != null && issueTitle != null) {
                return `${issueUrl}\n\n${issueTitle}\n\n\n\n\n\n${commentBlockquote}`;
              }
              if (issueTitle != null) {
                return `${issueTitle}\n\n\n\n\n\n${commentBlockquote}`;
              }
              return commentBlockquote;
            })(),
            agentOptionId: null,
          }}
        />
      )}
    </div>
  );
};
