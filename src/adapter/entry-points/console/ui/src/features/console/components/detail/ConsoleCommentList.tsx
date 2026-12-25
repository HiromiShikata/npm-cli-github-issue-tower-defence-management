import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { stripConsoleElapsedTimeLine } from '../../../../../../consoleElapsedTimeComment';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import type { AttachmentKind } from '../../lib/attachmentMedia';
import type { ImageProxyUrlBuilder } from '../../lib/imageProxy';
import type { ConsoleRepoContext } from '../../lib/markdown';
import {
  assignCrossReferencesToComments,
  nameWithOwnerOfIssueUrl,
} from '../../logic/commentCrossReferences';
import {
  loadCommentExpandedKeys,
  saveCommentExpandedKeys,
} from '../../logic/commentExpandedStorage';
import {
  DEFAULT_COMMENT_FOLD_LATEST_COUNT,
  DEFAULT_COMMENT_FOLD_OLDEST_COUNT,
} from '../../logic/commentFoldSettings';
import type {
  ConsoleCommentCreateTaskRestore,
  ConsoleCreateTaskBridge,
} from '../../logic/createTaskProject';
import { resolveCreateTaskDialogOptions } from '../../logic/createTaskProject';
import type {
  ConsoleComment,
  ConsoleCrossReference,
  ConsoleFieldOption,
  ConsoleStoryEntry,
} from '../../logic/types';
import { ConsoleRelativeTime } from '../common/ConsoleRelativeTime';
import type {
  ConsoleCheckboxToggleHandler,
  ConsoleReferenceLinkRenderer,
} from '../content/ConsoleMarkdownContent';
import { ConsoleMarkdownContent } from '../content/ConsoleMarkdownContent';
import type { IssueCreateParams } from '../layout/IssueCreateModalDialog';
import { IssueCreateModalDialog } from '../layout/IssueCreateModalDialog';
import { ConsoleCrossReferenceList } from './ConsoleCrossReferenceList';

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

// The body changes when a checkbox is toggled, so the reveal identity leaves it out.
const buildRevealIdentity = (comment: ConsoleComment): string =>
  `${comment.id}:${comment.author}:${comment.createdAt}`;

type ConsoleCommentBodyExpandedProps = {
  comment: ConsoleComment;
  crossReferences: ConsoleCrossReference[];
  currentNameWithOwner: string;
  now?: number;
  buildImageProxyUrl?: ImageProxyUrlBuilder;
  itemUrl?: string;
  renderReferenceLink?: ConsoleReferenceLinkRenderer;
  repoContext?: ConsoleRepoContext;
  onCommentCheckboxToggle?: (
    comment: ConsoleComment,
    checkboxIndex: number,
  ) => void;
  attachmentKinds?: ReadonlyMap<string, AttachmentKind>;
  mermaidFrameDocument?: MermaidFrameDocumentState;
  videoPreload?: 'auto' | 'metadata' | 'none';
};

const ConsoleCommentBodyExpanded = ({
  comment,
  crossReferences,
  currentNameWithOwner,
  now,
  buildImageProxyUrl,
  itemUrl,
  renderReferenceLink,
  repoContext,
  onCommentCheckboxToggle,
  attachmentKinds,
  mermaidFrameDocument,
  videoPreload,
}: ConsoleCommentBodyExpandedProps) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = (e: Event) => {
      const target = e.target;
      if (target instanceof Element && target.closest('button') !== null) {
        return;
      }
      e.stopPropagation();
    };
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
      <ConsoleCrossReferenceList
        references={crossReferences}
        currentNameWithOwner={currentNameWithOwner}
        now={now}
      />
      <ConsoleMarkdownContent
        body={comment.body}
        buildImageProxyUrl={buildImageProxyUrl}
        itemUrl={itemUrl}
        renderReferenceLink={renderReferenceLink}
        repoContext={repoContext}
        onCheckboxToggle={onCheckboxToggle}
        attachmentKinds={attachmentKinds}
        mermaidFrameDocument={mermaidFrameDocument}
        videoPreload={videoPreload}
      />
    </div>
  );
};

export type ConsoleCommentListProps = {
  comments: ConsoleComment[];
  isLoading: boolean;
  isReadingStoredCopy?: boolean;
  error: string | null;
  now?: number;
  buildImageProxyUrl?: ImageProxyUrlBuilder;
  itemUrl?: string;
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
  createTaskBridge?: ConsoleCreateTaskBridge;
  onCommentCheckboxToggle?: (
    comment: ConsoleComment,
    checkboxIndex: number,
  ) => void;
  oldestCount?: number;
  latestCount?: number;
  crossReferences?: ConsoleCrossReference[];
  attachmentKinds?: ReadonlyMap<string, AttachmentKind>;
  mermaidFrameDocument?: MermaidFrameDocumentState;
  videoPreload?: 'auto' | 'metadata' | 'none';
};

export const ConsoleCommentList = ({
  comments,
  isLoading,
  isReadingStoredCopy = false,
  error,
  now,
  buildImageProxyUrl,
  itemUrl,
  renderReferenceLink,
  repoContext,
  persistenceKey = null,
  issueUrl,
  issueTitle,
  storyEntries,
  agentOptions,
  onCreateIssueFromComment,
  createTaskBridge,
  onCommentCheckboxToggle,
  oldestCount = DEFAULT_COMMENT_FOLD_OLDEST_COUNT,
  latestCount = DEFAULT_COMMENT_FOLD_LATEST_COUNT,
  crossReferences = [],
  attachmentKinds,
  mermaidFrameDocument,
  videoPreload,
}: ConsoleCommentListProps) => {
  const [revealedIdentities, setRevealedIdentities] = useState<Set<string>>(
    () => new Set(),
  );
  const [pendingComment, setPendingComment] = useState<ConsoleComment | null>(
    null,
  );
  const latestComment = [...comments]
    .reverse()
    .find(
      (comment) => stripConsoleElapsedTimeLine(comment.body).trim().length > 0,
    );
  const latestKey =
    latestComment === undefined ? null : buildCommentKey(latestComment);

  useEffect(
    () => () => {
      createTaskBridge?.closeDialog();
    },
    [createTaskBridge],
  );
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => {
    const initialKeys =
      persistenceKey != null
        ? loadCommentExpandedKeys(persistenceKey)
        : new Set<string>();
    if (latestKey !== null) initialKeys.add(latestKey);
    return initialKeys;
  });

  useLayoutEffect(() => {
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

  const commentCreateTaskRestore = createTaskBridge?.commentCreateTaskRestore;
  const appliedCommentCreateTaskRestoreRef = useRef<
    ConsoleCommentCreateTaskRestore | undefined
  >(undefined);
  useEffect(() => {
    if (
      commentCreateTaskRestore === undefined ||
      commentCreateTaskRestore === appliedCommentCreateTaskRestoreRef.current
    ) {
      return;
    }
    const restoredComment = comments.find(
      (comment) =>
        buildCommentKey(comment) === commentCreateTaskRestore.commentKey,
    );
    if (restoredComment === undefined) {
      return;
    }
    appliedCommentCreateTaskRestoreRef.current = commentCreateTaskRestore;
    setPendingComment(restoredComment);
  }, [commentCreateTaskRestore, comments]);

  if (error !== null) {
    return (
      <p className="console-comment-notloaded" title={error}>
        Not loaded. Fetch failed.
      </p>
    );
  }

  if (isLoading && isReadingStoredCopy) {
    return <div className="console-comment-reading-stored-copy" />;
  }

  if (isLoading) {
    return <p className="console-comment-loading">Loading comments...</p>;
  }

  if (comments.length === 0) {
    return <p className="console-comment-empty">No comments.</p>;
  }

  const isSummaryMode = comments.length > 1;
  const isFolded = comments.length > oldestCount + latestCount;
  const oldestComments = isFolded ? comments.slice(0, oldestCount) : comments;
  const middleComments = isFolded
    ? comments.slice(oldestCount, comments.length - latestCount)
    : [];
  const latestComments = isFolded
    ? comments.slice(comments.length - latestCount)
    : [];
  const hiddenComments = middleComments.filter(
    (comment) => !revealedIdentities.has(buildRevealIdentity(comment)),
  );
  const revealedMiddleComments = middleComments.filter((comment) =>
    revealedIdentities.has(buildRevealIdentity(comment)),
  );

  const crossReferenceAssignment = assignCrossReferencesToComments(
    comments,
    crossReferences,
  );
  const commentIndexes = new Map(
    comments.map((comment, index) => [comment, index] as const),
  );
  const currentNameWithOwner = nameWithOwnerOfIssueUrl(issueUrl);

  const renderComment = (comment: ConsoleComment) => {
    const key = buildCommentKey(comment);
    const isExpanded = expandedKeys.has(key);
    const commentIndex = commentIndexes.get(comment) ?? -1;
    const commentCrossReferences =
      crossReferenceAssignment.commentCrossReferences[commentIndex] ?? [];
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
            <ConsoleRelativeTime iso={comment.createdAt} now={now} />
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
              createTaskBridge?.openDialog(buildCommentKey(comment));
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
            crossReferences={commentCrossReferences}
            currentNameWithOwner={currentNameWithOwner}
            now={now}
            buildImageProxyUrl={buildImageProxyUrl}
            itemUrl={itemUrl}
            renderReferenceLink={renderReferenceLink}
            repoContext={repoContext}
            onCommentCheckboxToggle={onCommentCheckboxToggle}
            attachmentKinds={attachmentKinds}
            mermaidFrameDocument={mermaidFrameDocument}
            videoPreload={videoPreload}
          />
        )}
      </article>
    );
  };

  const restoredCommentDraft =
    pendingComment !== null &&
    commentCreateTaskRestore !== undefined &&
    commentCreateTaskRestore.commentKey === buildCommentKey(pendingComment)
      ? commentCreateTaskRestore.draft
      : undefined;
  const createDialogOptions = resolveCreateTaskDialogOptions(
    createTaskBridge?.getSnapshot() ?? null,
    { storyEntries: storyEntries ?? [], agentOptions: agentOptions ?? [] },
    (pjcode) => createTaskBridge?.isDisplayedProject(pjcode) ?? true,
  );
  return (
    <div className="console-comment-list">
      {oldestComments.map(renderComment)}
      {hiddenComments.length > 0 && (
        <div className="console-comment-fold">
          <button
            type="button"
            className="console-comment-show-all"
            onClick={() => {
              setRevealedIdentities(
                (prev) =>
                  new Set([
                    ...prev,
                    ...hiddenComments.map(buildRevealIdentity),
                  ]),
              );
              setExpandedKeys((prev) => {
                const next = new Set(prev);
                for (const comment of hiddenComments) {
                  next.delete(buildCommentKey(comment));
                }
                return next;
              });
            }}
          >
            {`Show all ${comments.length} comments`}
          </button>
        </div>
      )}
      {revealedMiddleComments.map(renderComment)}
      {latestComments.map(renderComment)}
      {pendingComment !== null && onCreateIssueFromComment !== undefined && (
        <IssueCreateModalDialog
          storyEntries={createDialogOptions.storyEntries}
          agentOptions={createDialogOptions.agentOptions}
          initialDestination="workflow"
          onSubmitProject={onCreateIssueFromComment.onSubmitProject}
          onSubmitWorkflow={onCreateIssueFromComment.onSubmitWorkflow}
          onClose={() => {
            setPendingComment(null);
            createTaskBridge?.closeDialog();
          }}
          initialDraft={
            restoredCommentDraft ?? {
              title: '',
              body: (() => {
                const commentBlockquote = formatAsBlockquote(
                  pendingComment.body,
                );
                if (issueUrl != null && issueTitle != null) {
                  return `${issueUrl}\n\n${issueTitle}\n\n\n\n\n\n${commentBlockquote}`;
                }
                if (issueTitle != null) {
                  return `${issueTitle}\n\n\n\n\n\n${commentBlockquote}`;
                }
                return commentBlockquote;
              })(),
              agentOptionId: null,
            }
          }
        />
      )}
    </div>
  );
};
