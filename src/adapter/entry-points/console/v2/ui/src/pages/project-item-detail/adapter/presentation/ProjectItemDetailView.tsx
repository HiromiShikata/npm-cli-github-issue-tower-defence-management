import { type ReactNode, useState } from 'react';
import type { Comment } from '../../../../domain/Comment';
import { foldComments } from '../../../../domain/CommentFold';
import type { ProjectItemAction } from '../../../../domain/ProjectItemAction';
import type { PendingReviewComment } from '../../../../domain/ReviewCommentOverlay';
import type { ScreenData } from '../../../../usecase/screenData';
import {
  fenceMarkerOf,
  parseMarkdownCheckboxLine,
  toggleMarkdownCheckbox,
} from '../../domain/markdownCheckbox';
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
import { ProjectItemTitleEditor } from './ProjectItemTitleEditor';
import './ProjectItemDetailView.css';

type LocalEdits = {
  basedOn: ScreenData;
  body: string | null;
  commentBodies: Record<string, string>;
};
export type ProjectItemDetailViewProps = {
  screen: ScreenData;
  pendingReviewComments?: PendingReviewComment[];
  projectItemId: string;
  foldSettings: { oldestCount: number; latestCount: number };
  onSubmit: (action: ProjectItemDetailSubmitAction) => Promise<boolean>;
  notice: string | null;
  issueOperationsEnabled: boolean;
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
const safeExternalHref = (target: string): string | null => {
  const normalized = Array.from(target)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint > 0x20 && codePoint !== 0x7f;
    })
    .join('')
    .toLowerCase();
  return /^(https:|mailto:)/.test(normalized) ? target : null;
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
const inlineMarkdown = (text: string): ReactNode[] => {
  const next = (character: string): number[] => {
    const positions = Array<number>(text.length + 1).fill(-1);
    for (let index = text.length - 1; index >= 0; index -= 1) {
      positions[index] =
        text[index] === character ? index : positions[index + 1];
    }
    return positions;
  };
  const nextCloseBracket = next(']');
  const nextCloseParenthesis = next(')');
  const nextAsterisk = next('*');
  const nextUnderscore = next('_');
  const nextBacktick = next('`');
  const tokens = /(!?\[|\*\*|__|`|\*|_)/g;
  const parts: string[] = [];
  let plainTextEnd = 0;
  let match = tokens.exec(text);
  while (match) {
    const start = match.index;
    const token = match[0];
    let end = -1;
    if (token === '[' || token === '![') {
      const closeBracket = nextCloseBracket[start + token.length];
      if (
        closeBracket > start + token.length &&
        text[closeBracket + 1] === '('
      ) {
        const closeParenthesis = nextCloseParenthesis[closeBracket + 2];
        if (closeParenthesis >= closeBracket + 2) end = closeParenthesis + 1;
      }
    } else {
      const nextDelimiter =
        token === '`'
          ? nextBacktick[start + 1]
          : token.includes('*')
            ? nextAsterisk[start + token.length]
            : nextUnderscore[start + token.length];
      if (nextDelimiter > start + token.length) {
        if (
          (token === '**' || token === '__') &&
          text[nextDelimiter + 1] === token[0]
        ) {
          end = nextDelimiter + 2;
        } else if (token === '`' || token === '*' || token === '_') {
          end = nextDelimiter + 1;
        }
      }
    }
    if (end === -1) {
      tokens.lastIndex = start + 1;
      match = tokens.exec(text);
      continue;
    }
    if (start > plainTextEnd) parts.push(text.slice(plainTextEnd, start));
    parts.push(text.slice(start, end));
    plainTextEnd = end;
    tokens.lastIndex = end;
    match = tokens.exec(text);
  }
  if (plainTextEnd < text.length) parts.push(text.slice(plainTextEnd));
  return parts.map((part) => {
    const link = part.match(/^(!?)\[([^\]]+)\]\(([^)]*)\)$/);
    if (link) {
      const target = link[3].trim();
      const href = safeExternalHref(target);
      const imageSrc = href?.toLowerCase().startsWith('https:') ? href : null;
      return link[1] ? (
        imageSrc ? (
          <img
            alt={link[2]}
            key={`image-${link[2]}-${target}`}
            src={imageSrc}
          />
        ) : (
          link[2]
        )
      ) : href ? (
        <a
          href={href}
          key={`link-${link[2]}-${target}`}
          rel="noreferrer"
          target="_blank"
        >
          {link[2]}
        </a>
      ) : (
        link[2]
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

const UNORDERED_ITEM_PATTERN = /^\s*[-*+]\s+/;
const ORDERED_ITEM_PATTERN = /^\s*\d+[.)]\s+/;
const LIST_ITEM_MARKER_PATTERN = /^\s*(?:[-*+]|\d+[.)])\s+/;

type MarkdownCheckboxes = {
  nextIndex: number;
  onToggle: (checkboxIndex: number) => void;
};

const diffCodeChildren = (code: string[]): ReactNode[] => {
  let offset = 0;
  return code.flatMap((line, lineIndex) => {
    const text = lineIndex === code.length - 1 ? line : `${line}\n`;
    if (text === '') return [];
    const key = `diff-line-${offset}`;
    offset += text.length;
    const className = line.startsWith('+')
      ? 'console-markdown-diff-line-added'
      : line.startsWith('-')
        ? 'console-markdown-diff-line-removed'
        : null;
    return [
      className === null ? (
        text
      ) : (
        <span className={className} key={key}>
          {text}
        </span>
      ),
    ];
  });
};

const diffCodeBlock = (code: string[], key: string): ReactNode => (
  <pre className="console-markdown-diff-block" key={key}>
    <code className="language-diff">{diffCodeChildren(code)}</code>
  </pre>
);

const readIndentedDiffFence = (
  lines: string[],
  start: number,
): { block: ReactNode; next: number } | null => {
  const opening = lines[start].match(/^(\s+)```diff\s*$/);
  if (opening === null) return null;
  const indent = opening[1].length;
  const code: string[] = [];
  let index = start + 1;
  while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
    code.push(lines[index].replace(new RegExp(`^ {0,${indent}}`), ''));
    index += 1;
  }
  return { block: diffCodeBlock(code, `diff-${start}`), next: index + 1 };
};

const markdown = (
  body: string,
  checkboxes?: MarkdownCheckboxes,
  checkboxesEnabled = true,
): ReactNode => {
  const lines = body.replace(/\r/g, '').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const indentedDiffFence = readIndentedDiffFence(lines, index);
    if (indentedDiffFence !== null) {
      blocks.push(indentedDiffFence.block);
      index = indentedDiffFence.next;
      continue;
    }
    const fence = checkboxesEnabled
      ? fenceMarkerOf(line)
      : line.startsWith('```')
        ? '```'
        : null;
    if (fence !== null) {
      const language = checkboxesEnabled
        ? line.trim().slice(fence.length).trim()
        : line.slice(fence.length).trim();
      const code: string[] = [];
      index += 1;
      while (
        index < lines.length &&
        !(checkboxesEnabled
          ? lines[index].trim().startsWith(fence)
          : lines[index].startsWith(fence))
      ) {
        code.push(lines[index]);
        index += 1;
      }
      index += 1;
      blocks.push(
        <pre
          className={
            language === 'diff' ? 'console-markdown-diff-block' : undefined
          }
          key={`code-${index}`}
        >
          <code className={language ? `language-${language}` : undefined}>
            {language === 'diff' ? diffCodeChildren(code) : code.join('\n')}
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
          {markdown(quote.join('\n'), undefined, checkboxesEnabled)}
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
    const orderedItemPattern = checkboxesEnabled
      ? ORDERED_ITEM_PATTERN
      : /^\s*\d+\.\s+/;
    const listItemMarkerPattern = checkboxesEnabled
      ? LIST_ITEM_MARKER_PATTERN
      : /^\s*(?:[-*+]\s+|\d+\.\s+)/;
    if (UNORDERED_ITEM_PATTERN.test(line) || orderedItemPattern.test(line)) {
      const ordered = orderedItemPattern.test(line);
      const List = ordered ? 'ol' : 'ul';
      const items: {
        key: string;
        content: ReactNode;
        nested: ReactNode[];
      }[] = [];
      while (index < lines.length) {
        if (
          ordered
            ? orderedItemPattern.test(lines[index])
            : UNORDERED_ITEM_PATTERN.test(lines[index])
        ) {
          const checkbox = parseMarkdownCheckboxLine(lines[index]);
          if (
            checkbox !== null &&
            (checkboxes !== undefined || !checkboxesEnabled)
          ) {
            const checkboxIndex = checkboxes?.nextIndex ?? 0;
            const onToggle = checkboxes?.onToggle ?? (() => undefined);
            if (checkboxes !== undefined) checkboxes.nextIndex += 1;
            items.push({
              key: `${index}-${lines[index]}`,
              content: (
                <>
                  <input
                    checked={checkbox.checked}
                    disabled={!checkboxesEnabled}
                    data-checkbox-index={checkboxIndex}
                    onChange={() => onToggle(checkboxIndex)}
                    type="checkbox"
                  />{' '}
                  {inlineMarkdown(checkbox.text.trimStart())}
                </>
              ),
              nested: [],
            });
          } else {
            items.push({
              key: `${index}-${lines[index]}`,
              content: inlineMarkdown(
                lines[index].replace(listItemMarkerPattern, ''),
              ),
              nested: [],
            });
          }
          index += 1;
          continue;
        }
        const indentedDiffFence =
          items.length > 0 ? readIndentedDiffFence(lines, index) : null;
        if (indentedDiffFence === null) break;
        items[items.length - 1].nested.push(indentedDiffFence.block);
        index = indentedDiffFence.next;
      }
      blocks.push(
        <List key={`list-${index}`}>
          {items.map((item) => (
            <li key={item.key}>
              {item.content}
              {item.nested}
            </li>
          ))}
        </List>,
      );
      continue;
    }
    const paragraph: string[] = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !(checkboxesEnabled
        ? /^(#{1,6})\s|^> /.test(lines[index]) ||
          fenceMarkerOf(lines[index]) !== null ||
          LIST_ITEM_MARKER_PATTERN.test(lines[index]) ||
          /^\s+```diff\s*$/.test(lines[index])
        : /^(#{1,6})\s|^```|^\s+```diff\s*$|^> |^\s*[-*+]\s+|^\s*\d+\.\s+/.test(
            lines[index],
          ))
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    const paragraphText = paragraph.join('\n');
    const paragraphContent =
      !checkboxesEnabled && paragraph.some((line) => /^\s+```/.test(line))
        ? paragraphText
        : inlineMarkdown(paragraphText);
    blocks.push(<p key={`paragraph-${index}`}>{paragraphContent}</p>);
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
  pendingComments,
  foldSettings,
  onToggleCommentCheckbox,
  issueOperationsEnabled,
}: {
  comments: Comment[];
  pendingComments: Comment[];
  foldSettings: { oldestCount: number; latestCount: number };
  onToggleCommentCheckbox: (commentId: string, checkboxIndex: number) => void;
  issueOperationsEnabled: boolean;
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
          <p>
            {markdown(
              comment.body,
              pendingComments.some(
                (pending) => pending.commentId === comment.commentId,
              )
                ? undefined
                : {
                    nextIndex: 0,
                    onToggle: (checkboxIndex) =>
                      onToggleCommentCheckbox(comment.commentId, checkboxIndex),
                  },
              issueOperationsEnabled,
            )}
          </p>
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
              <p>{markdown(comment.body, undefined, issueOperationsEnabled)}</p>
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
  issueOperationsEnabled,
}: ProjectItemDetailViewProps) => {
  const [showFields, setShowFields] = useState(false);
  const [showDangerousActions, setShowDangerousActions] = useState(false);
  const [showTrigger, setShowTrigger] = useState(false);
  const [triggerUrl, setTriggerUrl] = useState('');
  const [triggerDate, setTriggerDate] = useState('');
  const [comment, setComment] = useState('');
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [pendingComments, setPendingComments] = useState<Comment[]>([]);
  const comments = screen.itemDetail?.comments ?? [];
  const [localEdits, setLocalEdits] = useState<LocalEdits | null>(null);
  const sameScreenEdits = localEdits?.basedOn === screen ? localEdits : null;
  const localBody = sameScreenEdits?.body ?? null;
  const localCommentBodies = sameScreenEdits?.commentBodies ?? {};
  const commentsWithLocalEdits = comments.map((comment) =>
    localCommentBodies[comment.commentId] === undefined
      ? comment
      : { ...comment, body: localCommentBodies[comment.commentId] },
  );
  const [descriptionExpanded, setDescriptionExpanded] = useState(
    comments.length === 0,
  );
  const item = screen.items.find(
    (candidate) => candidate.projectItemId === projectItemId,
  );
  const detail = screen.itemDetail?.detail;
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
  const toggleBodyCheckbox = (checkboxIndex: number) => {
    const body = toggleMarkdownCheckbox(
      localBody ?? detail.body,
      checkboxIndex,
    );
    setLocalEdits({
      basedOn: screen,
      body,
      commentBodies: localCommentBodies,
    });
    void announce({ type: 'UpdateIssueBody', body });
  };
  const toggleCommentCheckbox = (commentId: string, checkboxIndex: number) => {
    const current = commentsWithLocalEdits.find(
      (candidate) => candidate.commentId === commentId,
    );
    if (!current) return;
    const body = toggleMarkdownCheckbox(current.body, checkboxIndex);
    setLocalEdits({
      basedOn: screen,
      body: localBody,
      commentBodies: { ...localCommentBodies, [commentId]: body },
    });
    void announce({ type: 'UpdateIssueCommentBody', commentId, body });
  };
  return (
    <article className="console-detail pb-48">
      <header className="console-detail-header">
        <h1 className="console-detail-title">
          <span aria-hidden="true">
            {item.kind === 'PullRequest' ? '⑂' : '●'}{' '}
          </span>
          <span className="console-detail-title-text">
            {issueOperationsEnabled ? (
              <ProjectItemTitleEditor
                key={detail.title ?? item.title}
                title={detail.title ?? item.title}
                onRename={(newTitle) => {
                  void announce({ type: 'RenameIssue', newTitle });
                }}
              />
            ) : (
              (detail.title ?? item.title)
            )}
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
            ▸ Description
          </button>
          {descriptionExpanded ? (
            <div className="console-markdown">
              {markdown(
                localBody ?? detail.body,
                {
                  nextIndex: 0,
                  onToggle: toggleBodyCheckbox,
                },
                issueOperationsEnabled,
              )}
            </div>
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
          comments={commentsWithLocalEdits}
          pendingComments={pendingComments}
          foldSettings={foldSettings}
          onToggleCommentCheckbox={toggleCommentCheckbox}
          issueOperationsEnabled={issueOperationsEnabled}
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
