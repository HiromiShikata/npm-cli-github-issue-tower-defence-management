import { type ReactNode, useRef, useState } from 'react';
import type { Comment } from '../../../../domain/Comment';
import { foldComments } from '../../../../domain/CommentFold';
import type { ProjectItemAction } from '../../../../domain/ProjectItemAction';
import type { ScreenData } from '../../../../usecase/screenData';
import {
  buildProjectItemDetailActionViews,
  type ProjectItemDetailAction,
} from '../../domain/projectItemDetailActionView';
import {
  buildProjectItemDetailSubmitNotice,
  type ProjectItemDetailSubmitAction,
} from '../../domain/projectItemDetailSubmitNotice';
import './ProjectItemDetailView.css';

export type ProjectItemDetailViewProps = {
  screen: ScreenData;
  projectItemId: string;
  foldSettings: { oldestCount: number; latestCount: number };
  onSubmit: (action: ProjectItemDetailSubmitAction) => Promise<boolean>;
  notice: string | null;
};
const dateText = (date: Date) =>
  date.toISOString().replace('T', ' ').slice(0, 16);
const inlineMarkdown = (text: string): ReactNode[] => {
  const tokens =
    /(!?\[[^\]]+\]\([^\s)]+\)|\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*]+\*|_[^_]+_)/g;
  const parts = text.split(tokens);
  return parts.map((part) => {
    const link = part.match(/^(!?)\[([^\]]+)\]\(([^\s)]+)\)$/);
    if (link) {
      return link[1] ? (
        <img alt={link[2]} key={`image-${link[2]}-${link[3]}`} src={link[3]} />
      ) : (
        <a
          href={link[3]}
          key={`link-${link[2]}-${link[3]}`}
          rel="noreferrer"
          target="_blank"
        >
          {link[2]}
        </a>
      );
    }
    if (
      (part.startsWith('**') && part.endsWith('**')) ||
      (part.startsWith('__') && part.endsWith('__'))
    ) {
      return <strong key={`strong-${part}`}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={`code-${part}`}>{part.slice(1, -1)}</code>;
    }
    if (
      (part.startsWith('*') && part.endsWith('*')) ||
      (part.startsWith('_') && part.endsWith('_'))
    ) {
      return <em key={`em-${part}`}>{part.slice(1, -1)}</em>;
    }
    return part;
  });
};

const markdown = (body: string): ReactNode => {
  const lines = body.replace(/\r/g, '').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    if (line.startsWith('```')) {
      const language = line.slice(3).trim();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith('```')) {
        code.push(lines[index]);
        index += 1;
      }
      index += 1;
      blocks.push(
        <pre key={`code-${index}`}>
          <code className={language ? `language-${language}` : undefined}>
            {code.join('\n')}
          </code>
        </pre>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const headingContent = inlineMarkdown(heading[2]);
      const headingKey = `heading-${index}`;
      const headingElement =
        heading[1].length === 1 ? (
          <h1 key={headingKey}>{headingContent}</h1>
        ) : heading[1].length === 2 ? (
          <h2 key={headingKey}>{headingContent}</h2>
        ) : heading[1].length === 3 ? (
          <h3 key={headingKey}>{headingContent}</h3>
        ) : heading[1].length === 4 ? (
          <h4 key={headingKey}>{headingContent}</h4>
        ) : heading[1].length === 5 ? (
          <h5 key={headingKey}>{headingContent}</h5>
        ) : (
          <h6 key={headingKey}>{headingContent}</h6>
        );
      blocks.push(headingElement);
      index += 1;
      continue;
    }
    if (line.startsWith('> ')) {
      const quote: string[] = [];
      while (index < lines.length && lines[index].startsWith('> ')) {
        quote.push(lines[index].slice(2));
        index += 1;
      }
      blocks.push(
        <blockquote key={`quote-${index}`}>
          {markdown(quote.join('\n'))}
        </blockquote>,
      );
      continue;
    }
    if (
      /^\|.*\|$/.test(line) &&
      index + 1 < lines.length &&
      /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?$/.test(lines[index + 1])
    ) {
      const rows: string[][] = [];
      while (index < lines.length && /^\|.*\|$/.test(lines[index])) {
        rows.push(
          lines[index]
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((cell) => cell.trim()),
        );
        index += 1;
      }
      const [header, ...bodyRows] = rows;
      blocks.push(
        <table key={`table-${index}`}>
          <thead>
            <tr>
              {header.map((cell) => (
                <th key={`header-${cell}`}>{inlineMarkdown(cell)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.slice(1).map((row) => (
              <tr key={`row-${row.join('|')}`}>
                {row.map((cell) => (
                  <td key={`cell-${cell}`}>{inlineMarkdown(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const List = ordered ? 'ol' : 'ul';
      const items: ReactNode[] = [];
      while (
        index < lines.length &&
        (ordered
          ? /^\s*\d+\.\s+/.test(lines[index])
          : /^\s*[-*+]\s+/.test(lines[index]))
      ) {
        items.push(
          <li key={`${index}-${lines[index]}`}>
            {inlineMarkdown(
              lines[index].replace(/^\s*(?:[-*+]\s+|\d+\.\s+)/, ''),
            )}
          </li>,
        );
        index += 1;
      }
      blocks.push(<List key={`list-${index}`}>{items}</List>);
      continue;
    }
    const paragraph: string[] = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^(#{1,6})\s|^```|^> |^\s*[-*+]\s+|^\s*\d+\.\s+/.test(lines[index])
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    blocks.push(
      <p key={`paragraph-${index}`}>{inlineMarkdown(paragraph.join('\n'))}</p>,
    );
  }
  return blocks;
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
  foldSettings,
}: {
  comments: Comment[];
  foldSettings: { oldestCount: number; latestCount: number };
}) => {
  const [expanded, setExpanded] = useState(false);
  const folded = foldComments(comments, foldSettings);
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
        Comments <span>{comments.length}</span>
      </h2>
      {visible.map((comment) => (
        <article className="console-comment" key={comment.commentId}>
          <strong className="console-comment-author">{comment.author}</strong>
          <time className="console-comment-time">
            {dateText(comment.createdAt)}
          </time>
          <p>{markdown(comment.body)}</p>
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
              <p>{markdown(comment.body)}</p>
            </article>
          ))
        : null}
      {folded.isFolded ? (
        <button type="button" onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Hide comments' : `Show all ${comments.length} comments`}
        </button>
      ) : null}
    </section>
  );
};

export const ProjectItemDetailView = ({
  screen,
  projectItemId,
  foldSettings,
  onSubmit,
  notice,
}: ProjectItemDetailViewProps) => {
  const [showFields, setShowFields] = useState(false);
  const [showDangerousActions, setShowDangerousActions] = useState(false);
  const [showTrigger, setShowTrigger] = useState(false);
  const [triggerUrl, setTriggerUrl] = useState('');
  const [triggerDate, setTriggerDate] = useState('');
  const [comment, setComment] = useState('');
  const commentTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const item = screen.items.find(
    (candidate) => candidate.projectItemId === projectItemId,
  );
  const detail = screen.itemDetail?.detail;
  if (!item || !detail)
    return <div role="status">Item detail is not available</div>;
  const actionViews = buildProjectItemDetailActionViews(item, screen.project);
  const storyName = item.storyOptionId
    ? screen.stories.find((story) => story.storyOptionId === item.storyOptionId)
        ?.name
    : null;
  const mergeStatus = detail.pullRequest?.mergeStatus;
  const announce = (
    action:
      ProjectItemDetailAction | { type: 'SetAgent'; agentOptionId: string },
  ): Promise<boolean> => {
    const announcement = document.createElement('span');
    announcement.setAttribute('role', 'status');
    const text = buildProjectItemDetailSubmitNotice(screen, action);
    if (text !== null) {
      announcement.textContent = text;
      document.querySelector('.console-detail-dock')?.append(announcement);
    }
    const commentBody = commentBodyForAction(action);
    let pendingComment: HTMLElement | null = null;
    if (
      (action.type === 'Comment' ||
        action.type === 'CommentAndAwaitingWorkspace' ||
        action.type === 'CommentAndClose' ||
        action.type === 'ConfirmedAndClose') &&
      commentBody !== null &&
      commentBody.trim().length > 0
    ) {
      pendingComment = document.createElement('article');
      pendingComment.className = 'console-comment';
      const author = document.createElement('strong');
      author.className = 'console-comment-author';
      author.textContent = 'You';
      const body = document.createElement('p');
      body.textContent = commentBody;
      pendingComment.append(author, body);
      document.querySelector('[data-v2-comment-panel]')?.append(pendingComment);
    }
    return onSubmit(action);
  };
  const submitComment = async (action: ProjectItemAction) => {
    const body = commentBodyForAction(action);
    if (body !== null) {
      setComment('');
      if (commentTextareaRef.current !== null) {
        commentTextareaRef.current.value = '';
      }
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
          <span className="console-detail-title-text">
            {detail.title ?? item.title}
          </span>{' '}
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
          {storyName ? (
            <span className="console-detail-story-chip">{storyName}</span>
          ) : null}
          {mergeStatus?.isCiStateSuccess ? (
            <span className="console-detail-ci-chip">CI passing</span>
          ) : null}
          {mergeStatus &&
          !mergeStatus.isConflicted &&
          mergeStatus.mergeableStatus === 'MERGEABLE' ? (
            <span className="console-detail-merge-chip">No conflict</span>
          ) : null}
          {detail.state === 'closed' ? (
            <span className="console-detail-closed-label">Closed</span>
          ) : null}
        </div>
        <div className="console-detail-subbar">
          <a href={detail.url} target="_blank" rel="noreferrer">
            #{item.number}
          </a>
          <span className="console-detail-repo">
            {item.repositoryNameWithOwner ?? screen.project.name}
          </span>
          <span className="console-detail-createdat">
            opened{' '}
            {item.createdAt
              ? dateText(item.createdAt)
              : dateText(detail.updatedAt)}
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
          {item.dependedIssueUrls.map((url) => (
            <a
              className="console-markdown-reference console-markdown-reference-plain"
              href={url}
              key={url}
              rel="noreferrer"
              target="_blank"
            >
              {url}
            </a>
          ))}
        </div>
      ) : null}
      <div className="console-detail-body">
        <details className="console-panel" open>
          <summary>
            <h2>Description</h2>
            <span className="console-panel-open-link">open</span>
          </summary>
          <div className="console-markdown">{markdown(detail.body)}</div>
        </details>
        {item.kind === 'PullRequest' && detail.pullRequest ? (
          <section className="console-panel">
            <h2>
              Changed files <span>{detail.pullRequest.files.length}</span>
            </h2>
            <ul className="console-file-tree">
              {detail.pullRequest.files.map((file) => (
                <li className="console-file-row" key={file.path}>
                  <span className="console-file-path">
                    <span className="console-file-caret">▸</span>📄 {file.path}
                  </span>
                  <span
                    className={`console-file-badge console-file-badge-${file.status.toLowerCase()}`}
                  >
                    {file.status.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="console-file-add">+{file.additions}</span>
                  <span className="console-file-del">-{file.deletions}</span>
                  {file.patch ? (
                    <pre className="console-file-diff">{file.patch}</pre>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <CommentPanel
          comments={screen.itemDetail?.comments ?? []}
          foldSettings={foldSettings}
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
            <a href={pullRequest.url}>
              {pullRequest.summary?.title ?? pullRequest.url}
            </a>
          </section>
        ))}
      </div>
      <div className="console-detail-dock">
        {notice ? <span role="status">{notice}</span> : null}
        <textarea
          ref={commentTextareaRef}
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
              className={`console-action-button ${view.action.type === 'SubmitPullRequestReview' ? 'console-action-review' : view.action.type === 'Snooze' ? 'console-action-snooze' : 'console-action-green'}`}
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
                announce({
                  type: 'SaveReactivationTrigger',
                  dependedIssueUrls: triggerUrl
                    ? [triggerUrl]
                    : item.dependedIssueUrls,
                  nextActionDate: triggerDate
                    ? new Date(`${triggerDate}T00:00:00Z`)
                    : null,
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
