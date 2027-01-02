import { useState } from 'react';
import type { Comment } from '../../../../domain/Comment';
import { foldComments } from '../../../../domain/CommentFold';
import type { ProjectItemAction } from '../../../../domain/ProjectItemAction';
import type { PendingReviewComment } from '../../../../domain/ReviewCommentOverlay';
import type { ScreenData } from '../../../../usecase/screenData';
import { toggleMarkdownCheckbox } from '../../domain/markdownCheckbox';
import {
  buildProjectItemDetailActionViews,
  type ProjectItemDetailAction,
} from '../../domain/projectItemDetailActionView';
import type { ProjectItemDetailEditAction } from '../../domain/projectItemDetailEditAction';
import {
  buildProjectItemDetailSubmitNotice,
  type ProjectItemDetailSubmitAction,
} from '../../domain/projectItemDetailSubmitNotice';
import { ProjectItemChangedFileDiff } from './ProjectItemChangedFileDiff';
import {
  buildReferenceTitles,
  type ProjectItemMarkdownReferences,
} from './ProjectItemIssueReference';
import { ProjectItemMarkdown, safeExternalHref } from './ProjectItemMarkdown';
import { ProjectItemTitleEditor } from './ProjectItemTitleEditor';
import './ProjectItemDetailView.css';

export type ProjectItemDetailViewProps = {
  screen: ScreenData;
  pendingReviewComments?: PendingReviewComment[];
  projectItemId: string;
  foldSettings: { oldestCount: number; latestCount: number };
  onSubmit: (action: ProjectItemDetailSubmitAction) => Promise<boolean>;
  notice: string | null;
  issueOperationsEnabled?: boolean;
};
type AnnouncementAction =
  | ProjectItemDetailAction
  | ProjectItemDetailEditAction
  | { type: 'SetAgent'; agentOptionId: string }
  | Extract<ProjectItemDetailSubmitAction, { type: 'AddReviewComment' }>;
const dateText = (date: Date) =>
  date.toISOString().replace('T', ' ').slice(0, 16);
const relativeTime = (date: Date) => {
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};
const parseNextActionDate = (value: string): Date | null | undefined => {
  if (value.length === 0) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : undefined;
};
const commentBodyForAction = (
  action: ProjectItemDetailSubmitAction,
): string | null => {
  if (action.type === 'Comment') return action.body;
  if (action.type === 'CommentAndAwaitingWorkspace') return action.body;
  if (action.type === 'CommentAndClose') return action.body;
  if (action.type === 'ConfirmedAndClose') return 'confirmed';
  return null;
};

const CommentPanel = ({
  comments,
  pendingComments,
  foldSettings,
  references,
  onToggleTask,
}: {
  comments: Comment[];
  pendingComments: Comment[];
  foldSettings: { oldestCount: number; latestCount: number };
  references: ProjectItemMarkdownReferences;
  onToggleTask?: (
    commentId: string,
    body: string,
    checkboxIndex: number,
  ) => void;
}) => {
  const [expanded, setExpanded] = useState(false);
  const displayedComments = [
    ...comments,
    ...pendingComments.filter(
      (pending) => !comments.some((comment) => comment.body === pending.body),
    ),
  ];
  const folded = foldComments(displayedComments, foldSettings);
  const visible =
    expanded || !folded.isFolded
      ? [
          ...folded.oldestComments,
          ...folded.foldedComments,
          ...folded.latestComments,
        ]
      : [...folded.oldestComments, ...folded.latestComments];
  return (
    <section className="console-panel" data-v2-comment-panel="true">
      <h2>
        Comments <span>{displayedComments.length}</span>
      </h2>
      {visible.map((comment) => (
        <article
          className={`console-comment ${folded.latestComments.some((latest) => latest.commentId === comment.commentId) ? 'console-comment-latest' : ''}`}
          key={comment.commentId}
        >
          <strong className="console-comment-author">{comment.author}</strong>
          <time className="console-comment-time">
            {relativeTime(comment.createdAt)}
          </time>
          <ProjectItemMarkdown
            body={comment.body}
            references={references}
            variant="comment"
            onToggleTask={
              onToggleTask === undefined
                ? undefined
                : (checkboxIndex) =>
                    onToggleTask(comment.commentId, comment.body, checkboxIndex)
            }
          />
        </article>
      ))}
      {!expanded && folded.isFolded
        ? folded.foldedComments.map((comment) => (
            <article
              className="console-comment hidden"
              key={`folded:${comment.commentId}`}
            >
              <strong className="console-comment-author">
                {comment.author}
              </strong>
              <time className="console-comment-time">
                {dateText(comment.createdAt)}
              </time>
              <ProjectItemMarkdown
                body={comment.body}
                references={references}
                variant="comment"
                onToggleTask={
                  onToggleTask === undefined
                    ? undefined
                    : (checkboxIndex) =>
                        onToggleTask(
                          comment.commentId,
                          comment.body,
                          checkboxIndex,
                        )
                }
              />
            </article>
          ))
        : null}
      {folded.isFolded ? (
        <button type="button" onClick={() => setExpanded((value) => !value)}>
          {expanded
            ? 'Hide comments'
            : `Show all ${displayedComments.length} comments`}
        </button>
      ) : null}
    </section>
  );
};

export const ProjectItemDetailView = ({
  screen,
  pendingReviewComments = [],
  projectItemId,
  foldSettings,
  onSubmit,
  notice,
  issueOperationsEnabled = false,
}: ProjectItemDetailViewProps) => {
  const [showFields, setShowFields] = useState(false);
  const [showDangerousActions, setShowDangerousActions] = useState(false);
  const [showTrigger, setShowTrigger] = useState(false);
  const [triggerUrl, setTriggerUrl] = useState('');
  const [triggerDate, setTriggerDate] = useState('');
  const [comment, setComment] = useState('');
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [pendingComments, setPendingComments] = useState<Comment[]>([]);
  const [bodyOverrides, setBodyOverrides] = useState<Record<string, string>>(
    {},
  );
  const [commentOverrides, setCommentOverrides] = useState<
    Record<string, string>
  >({});
  const comments = screen.itemDetail?.comments ?? [];
  const [descriptionExpanded, setDescriptionExpanded] = useState(
    comments.length === 0,
  );
  const item = screen.items.find(
    (candidate) => candidate.projectItemId === projectItemId,
  );
  const detail = screen.itemDetail?.detail;
  const markdownReferences: ProjectItemMarkdownReferences = {
    repositoryNameWithOwner: item?.repositoryNameWithOwner ?? null,
    titles: buildReferenceTitles(screen.items),
    itemUrl:
      item?.repositoryNameWithOwner === undefined
        ? null
        : `https://github.com/${item.repositoryNameWithOwner}/${item.kind === 'PullRequest' ? 'pull' : 'issues'}/${item.number}`,
  };
  if (!item || !detail)
    return <div role="status">Item detail is not available</div>;
  const actionViews = buildProjectItemDetailActionViews(item, screen.project);
  const storyName = item.storyOptionId
    ? (screen.stories.find(
        (story) => story.storyOptionId === item.storyOptionId,
      )?.name ?? null)
    : null;
  const mergeStatus = detail.pullRequest?.mergeStatus;
  const detailHref = safeExternalHref(detail.url ?? '');
  const ciLabel = mergeStatus
    ? mergeStatus.isPassedAllCiJob && mergeStatus.isCiStateSuccess
      ? 'CI passing'
      : 'CI failing'
    : null;
  const mergeLabel =
    mergeStatus?.mergeableStatus === 'MERGEABLE'
      ? 'No conflict'
      : mergeStatus?.mergeableStatus === 'CONFLICTING'
        ? 'Conflict'
        : mergeStatus?.mergeableStatus === 'UNKNOWN'
          ? 'Checking merge status'
          : null;
  const fileDirectories = detail.pullRequest
    ? Array.from(
        new Set(
          detail.pullRequest.files.flatMap((file) => {
            const parts = file.path.split('/');
            return parts
              .slice(0, -1)
              .map((_, index) => parts.slice(0, index + 1).join('/'));
          }),
        ),
      )
    : [];
  const announce = (action: AnnouncementAction): Promise<boolean> => {
    const text = buildProjectItemDetailSubmitNotice(screen, action);
    setLocalNotice(text);
    const commentBody = commentBodyForAction(action);
    if (
      (action.type === 'Comment' ||
        action.type === 'CommentAndAwaitingWorkspace' ||
        action.type === 'CommentAndClose' ||
        action.type === 'ConfirmedAndClose') &&
      commentBody !== null &&
      commentBody.trim().length > 0
    ) {
      setPendingComments((current) => [
        ...current,
        {
          commentId: crypto.randomUUID(),
          projectItemId,
          author: 'You',
          body: commentBody,
          createdAt: new Date(),
        },
      ]);
    }
    return new Promise<boolean>((resolve) => {
      setTimeout(() => {
        void onSubmit(action).then(resolve);
      }, 0);
    });
  };
  const displayedBody = bodyOverrides[projectItemId] ?? detail.body;
  const submitBodyToggle = (checkboxIndex: number) => {
    const body = displayedBody;
    const nextBody = toggleMarkdownCheckbox(body, checkboxIndex);
    setBodyOverrides((current) => ({ ...current, [projectItemId]: nextBody }));
    void announce({
      type: 'UpdateIssueBody',
      body: nextBody,
      previousBody: body,
    }).then((accepted) => {
      if (accepted) return;
      setBodyOverrides((current) =>
        current[projectItemId] === nextBody
          ? Object.fromEntries(
              Object.entries(current).filter(
                ([itemId]) => itemId !== projectItemId,
              ),
            )
          : current,
      );
    });
  };
  const submitCommentToggle = (
    commentId: string,
    body: string,
    checkboxIndex: number,
  ) => {
    const currentBody = commentOverrides[commentId] ?? body;
    const nextBody = toggleMarkdownCheckbox(currentBody, checkboxIndex);
    setCommentOverrides((current) => ({ ...current, [commentId]: nextBody }));
    void announce({
      type: 'UpdateIssueCommentBody',
      commentId,
      body: nextBody,
      previousBody: currentBody,
    }).then((accepted) => {
      if (accepted) return;
      setCommentOverrides((current) =>
        current[commentId] === nextBody
          ? Object.fromEntries(
              Object.entries(current).filter(
                ([currentCommentId]) => currentCommentId !== commentId,
              ),
            )
          : current,
      );
    });
  };
  const submitComment = async (action: ProjectItemAction) => {
    const body = commentBodyForAction(action);
    if (body !== null) {
      setComment('');
    }
    if (await announce(action)) {
      setComment('');
    } else if (body !== null) {
      setComment(body);
    }
  };
  return (
    <article className="console-detail pb-48">
      <header className="console-detail-header">
        <h1 className="console-detail-title">
          <span aria-hidden="true">
            {item.kind === 'PullRequest' ? '⑂' : '●'}{' '}
          </span>
          {issueOperationsEnabled ? (
            <ProjectItemTitleEditor
              title={detail.title ?? item.title}
              onRename={(newTitle) =>
                announce({
                  type: 'RenameIssue',
                  newTitle,
                  previousTitle: detail.title ?? item.title,
                })
              }
            />
          ) : (
            <span className="console-detail-title-text">
              {detail.title ?? item.title}
            </span>
          )}{' '}
          <span className="console-detail-number">
            {item.kind === 'PullRequest'
              ? `PR #${item.number}`
              : `#${item.number}`}
          </span>
        </h1>
        <h2
          style={{
            clip: 'rect(0 0 0 0)',
            height: 1,
            overflow: 'hidden',
            position: 'absolute',
            width: 1,
          }}
        >
          {detail.title ?? item.title}
        </h2>
        <div className="console-detail-topline">
          <span className="console-detail-status-chip">
            {item.status ?? detail.state}
          </span>
          {item.agent ? (
            <span className="console-detail-agent-chip">{item.agent}</span>
          ) : null}
          {storyName !== null ? (
            <span className="console-detail-story-chip">
              <span className="console-story-dot" aria-hidden="true">
                ●
              </span>
              {storyName}
            </span>
          ) : null}
          {ciLabel ? (
            <span
              className={`console-detail-ci-chip ${ciLabel === 'CI failing' ? 'console-detail-ci-failing' : ''}`}
              title={ciLabel}
            >
              {ciLabel}
            </span>
          ) : null}
          {mergeLabel ? (
            <span
              className={`console-detail-merge-chip ${mergeLabel === 'Conflict' ? 'console-detail-merge-conflict' : mergeLabel === 'Checking merge status' ? 'console-detail-merge-unknown' : ''}`}
              title={mergeLabel}
            >
              {mergeLabel}
            </span>
          ) : null}
          {mergeStatus?.isBranchOutOfDate ? (
            <span className="console-detail-outofdate-chip">Out of date</span>
          ) : null}
          {detail.state === 'closed' ? (
            <span className="console-detail-closed-label">Closed</span>
          ) : null}
        </div>
        <div className="console-detail-subbar">
          {detailHref ? (
            <a href={detailHref} target="_blank" rel="noreferrer">
              #{item.number}
            </a>
          ) : (
            <span>#{item.number}</span>
          )}
          <span className="console-detail-repo">
            {item.repositoryNameWithOwner ?? screen.project.name}
          </span>
          <span className="console-detail-createdat">
            opened{' '}
            {item.createdAt
              ? relativeTime(item.createdAt)
              : relativeTime(detail.updatedAt)}
          </span>
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard?.writeText(detail.url ?? '')
            }
          >
            Copy URL
          </button>
          {detail.labels?.map((label) => (
            <span className="console-label-chip" key={label}>
              {label}
            </span>
          ))}
        </div>
      </header>
      {item.dependedIssueUrls.length > 0 ? (
        <div className="console-detail-depended-issue-url">
          <span className="console-detail-depended-issue-url-label">
            Depended Issue URL
          </span>
          {item.dependedIssueUrls.map((url) =>
            (() => {
              const href = safeExternalHref(url);
              return href ? (
                <a
                  className="console-markdown-reference console-markdown-reference-plain"
                  href={href}
                  key={url}
                  rel="noreferrer"
                  target="_blank"
                >
                  {url}
                </a>
              ) : (
                <span
                  className="console-markdown-reference console-markdown-reference-plain"
                  key={url}
                >
                  {url}
                </span>
              );
            })(),
          )}
        </div>
      ) : null}
      <div className="console-detail-body">
        <section className="console-panel">
          <button
            aria-expanded={descriptionExpanded}
            className="console-panel-toggle"
            type="button"
            onClick={() => setDescriptionExpanded((value) => !value)}
          >
            {descriptionExpanded ? '▾ Description' : '▸ Description'}
          </button>
          {descriptionExpanded ? (
            <ProjectItemMarkdown
              body={displayedBody}
              references={markdownReferences}
              onToggleTask={
                issueOperationsEnabled ? submitBodyToggle : undefined
              }
            />
          ) : null}
        </section>
        {item.kind === 'PullRequest' && detail.pullRequest ? (
          <section className="console-panel">
            <h2>
              Changed files <span>{detail.pullRequest.files.length}</span>
            </h2>
            <ul className="console-file-tree">
              {fileDirectories.map((directory) => (
                <li className="console-file-directory" key={directory}>
                  <span aria-hidden="true">📁</span> {directory}
                </li>
              ))}
              {detail.pullRequest.files.map((file) => (
                <li key={file.path}>
                  <details className="console-file-row">
                    <summary>
                      <span className="console-file-path">
                        <span className="console-file-caret">▸</span>📄{' '}
                        {file.path}
                      </span>
                      <span
                        className={`console-file-badge console-file-badge-${file.status.toLowerCase()}`}
                      >
                        {file.status.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="console-file-add">
                        +{file.additions}
                      </span>
                      <span className="console-file-del">
                        -{file.deletions}
                      </span>
                    </summary>
                    <ProjectItemChangedFileDiff
                      path={file.path}
                      patch={file.patch}
                      pendingReviewComments={pendingReviewComments.filter(
                        (comment) => comment.path === file.path,
                      )}
                      onAddReviewComment={async (target) => {
                        await announce({ type: 'AddReviewComment', ...target });
                      }}
                    />
                  </details>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <CommentPanel
          comments={comments.map((comment) => ({
            ...comment,
            body: commentOverrides[comment.commentId] ?? comment.body,
          }))}
          pendingComments={pendingComments}
          foldSettings={foldSettings}
          references={markdownReferences}
          onToggleTask={
            issueOperationsEnabled ? submitCommentToggle : undefined
          }
        />
        {item.kind === 'PullRequest' && detail.pullRequest ? (
          <details className="console-panel" open>
            <summary>
              <h2 className="inline">
                Commits <span>{detail.pullRequest.commits.length}</span>
              </h2>
            </summary>
            {detail.pullRequest.commits.map((commit) => (
              <div key={commit.sha}>
                {commit.message} <small>{commit.author}</small>
              </div>
            ))}
          </details>
        ) : null}
        {detail.relatedPullRequests?.map((pullRequest) => (
          <section className="console-panel" key={pullRequest.url}>
            <h2>Related pull request</h2>
            {(() => {
              const href = safeExternalHref(pullRequest.url);
              return href ? (
                <a href={href}>
                  {pullRequest.summary?.title ?? pullRequest.url}
                </a>
              ) : (
                <span>{pullRequest.summary?.title ?? pullRequest.url}</span>
              );
            })()}
          </section>
        ))}
      </div>
      <div className="console-detail-dock">
        {(notice ?? localNotice) ? (
          <span role="status">{notice ?? localNotice}</span>
        ) : null}
        <textarea
          placeholder="Leave a comment…"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
        />
        <button
          className="console-action-button console-action-green"
          type="button"
          onClick={() => submitComment({ type: 'Comment', body: comment })}
        >
          Comment
        </button>
        <button
          className="console-action-button console-action-green"
          type="button"
          onClick={() =>
            submitComment({
              type: 'CommentAndAwaitingWorkspace',
              body: comment,
            })
          }
        >
          Comment &amp; Awaiting Workspace
        </button>
        <button
          className="console-action-button console-action-green"
          type="button"
          onClick={() =>
            submitComment({ type: 'CommentAndClose', body: comment })
          }
        >
          Comment &amp; Close
        </button>
        <button
          className="console-action-button console-action-green"
          type="button"
          onClick={() => submitComment({ type: 'ConfirmedAndClose' })}
        >
          Confirmed &amp; Close
        </button>
        <div className="console-operation-bar">
          {actionViews.map((view) => (
            <button
              className={`console-action-button ${view.action.type === 'SubmitPullRequestReview' ? (view.action.action === 'unnecessary' ? 'console-action-neutral' : view.action.action === 'totally wrong' ? 'console-action-review' : 'console-action-green') : view.action.type === 'Snooze' ? 'console-action-snooze' : view.action.type === 'Close' || view.action.type === 'CloseNotPlanned' || view.action.type === 'OkAndAwaitingWorkspace' || view.action.type === 'SetStatus' || view.action.type === 'SetInTmuxByHuman' ? 'console-action-green' : 'console-action-green'}`}
              data-action={view.action.type}
              data-review-action={
                view.action.type === 'SubmitPullRequestReview'
                  ? view.action.action
                  : undefined
              }
              type="button"
              key={view.label}
              onClick={() => announce(view.action)}
            >
              {view.label}
            </button>
          ))}
          <button
            className="console-action-button console-action-secondary"
            type="button"
            onClick={() => setShowFields((value) => !value)}
          >
            ⚙
          </button>
          <button
            className="console-action-button console-action-danger"
            type="button"
            onClick={() => setShowDangerousActions((value) => !value)}
          >
            ⚠
          </button>
          {showDangerousActions ? (
            <button
              className="console-action-button console-action-danger"
              type="button"
              onClick={() => {
                void announce({ type: 'DeleteAllComments' });
                setShowDangerousActions(false);
              }}
            >
              Delete All Comments
            </button>
          ) : null}
          <button
            aria-label="Reactivation Trigger"
            className="console-action-button console-action-secondary"
            type="button"
            onClick={() => setShowTrigger(true)}
          >
            ···
          </button>
          <button
            className="console-action-button console-action-danger"
            type="button"
            disabled
          >
            Reject
          </button>
        </div>
        {showFields ? (
          <div>
            <label>
              Set story
              <select
                aria-label="Set story"
                onChange={(event) => {
                  if (event.target.value)
                    announce({
                      type: 'SetStory',
                      storyOptionId: event.target.value,
                    });
                }}
              >
                <option value="">Select story</option>
                {screen.stories.map((story) => (
                  <option key={story.storyOptionId} value={story.storyOptionId}>
                    {story.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Set agent
              <select
                aria-label="Set agent"
                onChange={(event) => {
                  if (event.target.value)
                    announce({
                      type: 'SetAgent',
                      agentOptionId: event.target.value,
                    });
                }}
              >
                <option value="">Select agent</option>
                {screen.project.agentOptions?.map((agent) => (
                  <option key={agent.name} value={agent.name}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
        {showTrigger ? (
          <div>
            <label>
              Depended Issue URL
              <input
                aria-label="Depended Issue URL"
                value={triggerUrl}
                onChange={(event) => setTriggerUrl(event.target.value)}
              />
            </label>
            <label>
              Next Action Date
              <input
                aria-label="Next Action Date"
                value={triggerDate}
                onChange={(event) => setTriggerDate(event.target.value)}
              />
            </label>
            <button
              type="button"
              onClick={() => {
                const nextActionDate = parseNextActionDate(triggerDate);
                if (nextActionDate === undefined) {
                  setLocalNotice('Invalid Next Action Date');
                  return;
                }
                announce({
                  type: 'SaveReactivationTrigger',
                  dependedIssueUrls: triggerUrl
                    ? [triggerUrl]
                    : item.dependedIssueUrls,
                  nextActionDate,
                  nextActionHour: item.nextActionHour,
                });
                setShowTrigger(false);
              }}
            >
              Save
            </button>
          </div>
        ) : null}
      </div>
    </article>
  );
};
