import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import type { AttachmentKind } from '../../lib/attachmentMedia';
import { sharedConsoleRequestPriorityGate } from '../../lib/consoleRequestPriorityGate';
import type { ImageProxyUrlBuilder } from '../../lib/imageProxy';
import { colorFromEnum } from '../../logic/colors';
import {
  assignCrossReferencesToComments,
  nameWithOwnerOfIssueUrl,
} from '../../logic/commentCrossReferences';
import type { CommentFoldSettings } from '../../logic/commentFoldSettings';
import type { ConsoleCreateTaskBridge } from '../../logic/createTaskProject';
import {
  parseGitHubReferenceUrl,
  parseNameWithOwner,
} from '../../logic/references';
import { formatFullTimestamp } from '../../logic/relativeTime';
import type {
  ConsoleChangedFile,
  ConsoleColor,
  ConsoleComment,
  ConsoleCommit,
  ConsoleCrossReference,
  ConsoleFieldOption,
  ConsoleIssueState,
  ConsoleListItem,
  ConsoleMergeableStatus,
  ConsoleOverlayStatus,
  ConsolePullRequestStatus,
  ConsoleRelatedPullRequest,
  ConsoleStoryEntry,
} from '../../logic/types';
import { ConsoleRelativeTime } from '../common/ConsoleRelativeTime';
import type { ConsoleReferenceLinkRenderer } from '../content/ConsoleMarkdownContent';
import { ConsoleMarkdownContent } from '../content/ConsoleMarkdownContent';
import { ConsolePanel } from '../layout/ConsolePanel';
import type { IssueCreateParams } from '../layout/IssueCreateModalDialog';
import { ConsoleChangedFileList } from './ConsoleChangedFileList';
import { ConsoleCommentList } from './ConsoleCommentList';
import { ConsoleCommitList } from './ConsoleCommitList';
import { ConsoleCopyUrlButton } from './ConsoleCopyUrlButton';
import { ConsoleCrossReferenceList } from './ConsoleCrossReferenceList';
import type { ConsoleAddInlineComment } from './ConsoleFileDiff';
import { ConsoleItemIcon } from './ConsoleItemIcon';
import { ConsoleItemTitleEditor } from './ConsoleItemTitleEditor';
import { ConsolePullRequestDetail } from './ConsolePullRequestDetail';
import { ConsolePullRequestMergeableChip } from './ConsolePullRequestMergeableChip';
import { ConsolePullRequestStatusBadges } from './ConsolePullRequestStatusBadges';

export const CONSOLE_UNCONFIRMED_COPY_MESSAGE =
  'the latest is not confirmed by the server';

export type ConsoleRelatedPullRequestView = {
  pullRequest: ConsoleRelatedPullRequest;
  files: ConsoleChangedFile[];
  filesAreLoading: boolean;
  filesError: string | null;
  commits: ConsoleCommit[];
  commitsAreLoading: boolean;
  commitsError: string | null;
  filesAreUnconfirmed?: boolean;
  commitsAreUnconfirmed?: boolean;
};

const EMPTY_CROSS_REFERENCES: ConsoleCrossReference[] = [];

export type ConsoleItemDetailProps = {
  item: ConsoleListItem;
  storyName: string | null;
  storyColorEnum: ConsoleColor | null;
  overlayStatus: ConsoleOverlayStatus | null;
  statusOptions: ConsoleFieldOption[];
  state: ConsoleIssueState | null;
  body: string;
  bodyIsLoading: boolean;
  bodyIsReadingStoredCopy?: boolean;
  bodyError: string | null;
  comments: ConsoleComment[];
  commentsAreLoading: boolean;
  commentsAreReadingStoredCopy?: boolean;
  commentsError: string | null;
  crossReferences?: ConsoleCrossReference[];
  crossReferencesError?: string | null;
  files: ConsoleChangedFile[];
  filesAreLoading: boolean;
  filesError: string | null;
  commits: ConsoleCommit[];
  commitsAreLoading: boolean;
  commitsError: string | null;
  stateError: string | null;
  pullRequestStatus: ConsolePullRequestStatus | null;
  pullRequestStatusError: string | null;
  unconfirmedSections?: string[];
  consoleOnline?: boolean;
  relatedPullRequests: ConsoleRelatedPullRequestView[];
  relatedPullRequestsError: string | null;
  now?: number;
  commentComposer: ReactNode;
  operationBar: ReactNode;
  buildImageProxyUrl?: ImageProxyUrlBuilder;
  itemUrl?: string;
  renderReferenceLink?: ConsoleReferenceLinkRenderer;
  onAddInlineComment?: ConsoleAddInlineComment;
  onTitleRename?: ((newTitle: string) => Promise<void>) | null;
  onBodyCheckboxToggle?: (checkboxIndex: number) => void;
  onCommentCheckboxToggle?: (
    comment: ConsoleComment,
    checkboxIndex: number,
  ) => void;
  commentFoldSettings?: CommentFoldSettings;
  storyEntries?: ConsoleStoryEntry[];
  agentOptions?: ConsoleFieldOption[];
  onCreateIssueFromComment?: {
    onSubmitProject: (params: IssueCreateParams) => Promise<void>;
    onSubmitWorkflow: (params: IssueCreateParams) => Promise<void>;
  };
  createTaskBridge?: ConsoleCreateTaskBridge;
  attachmentKinds?: ReadonlyMap<string, AttachmentKind>;
  mermaidFrameDocument?: MermaidFrameDocumentState;
};

export const ConsoleItemDetail = ({
  item,
  storyName,
  storyColorEnum,
  overlayStatus,
  statusOptions,
  state,
  body,
  bodyIsLoading,
  bodyIsReadingStoredCopy = false,
  bodyError,
  comments,
  commentsAreLoading,
  commentsAreReadingStoredCopy = false,
  commentsError,
  crossReferences = EMPTY_CROSS_REFERENCES,
  crossReferencesError = null,
  files,
  filesAreLoading,
  filesError,
  commits,
  commitsAreLoading,
  commitsError,
  stateError,
  pullRequestStatus,
  pullRequestStatusError,
  relatedPullRequests,
  relatedPullRequestsError,
  now,
  commentComposer,
  operationBar,
  buildImageProxyUrl,
  itemUrl,
  renderReferenceLink,
  onAddInlineComment,
  onTitleRename,
  onBodyCheckboxToggle,
  onCommentCheckboxToggle,
  commentFoldSettings,
  storyEntries,
  agentOptions,
  onCreateIssueFromComment,
  createTaskBridge,
  attachmentKinds,
  mermaidFrameDocument,
}: ConsoleItemDetailProps) => {
  const [detailMediaRelease] = useState(() =>
    sharedConsoleRequestPriorityGate.beginForegroundMedia(),
  );
  const detailRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    return detailMediaRelease;
  }, [detailMediaRelease]);
  useLayoutEffect(() => {
    if (bodyIsLoading || commentsAreLoading) return;
    let released = false;
    const releaseWhenMediaHoldsExist = (): void => {
      const detail = detailRef.current;
      if (detail === null || released) return;
      const markdownBlocks = Array.from(
        detail.querySelectorAll<HTMLElement>('.console-markdown'),
      );
      const media = Array.from(detail.querySelectorAll('img, video'));
      const markdownRendered = markdownBlocks.every((block) =>
        block.hasAttribute('data-console-media-mounted'),
      );
      const mediaHoldsExist = media.every(
        (element) =>
          element.getAttribute('data-console-foreground-media') === 'true' ||
          (element instanceof HTMLImageElement && element.complete) ||
          (element instanceof HTMLVideoElement && element.readyState >= 2),
      );
      if (markdownRendered && mediaHoldsExist) {
        released = true;
        detailMediaRelease();
        return;
      }
    };
    const observer = new MutationObserver(releaseWhenMediaHoldsExist);
    const detail = detailRef.current;
    if (detail !== null) {
      observer.observe(detail, {
        attributes: true,
        childList: true,
        subtree: true,
      });
    }
    releaseWhenMediaHoldsExist();
    return () => {
      observer.disconnect();
    };
  }, [bodyIsLoading, commentsAreLoading, detailMediaRelease]);
  const resolvedState = state?.state ?? 'open';
  const merged = state?.merged ?? false;
  const resolvedStateReason = state?.stateReason ?? '';
  const closedStateLabel =
    !item.isPr && resolvedState === 'closed' ? 'Closed' : null;
  const repoContext = parseNameWithOwner(item.nameWithOwner) ?? undefined;
  const storyPalette = colorFromEnum(storyColorEnum);
  const displayStatus: ConsoleOverlayStatus | null =
    overlayStatus !== null
      ? overlayStatus
      : item.status !== null
        ? {
            name: item.status,
            color:
              statusOptions.find((o) => o.name === item.status)?.color ??
              'GRAY',
          }
        : null;
  const statusPalette =
    displayStatus !== null ? colorFromEnum(displayStatus.color) : null;
  const filesCount =
    filesAreLoading || filesError !== null ? null : files.length;
  const descriptionCrossReferences =
    commentsAreLoading || commentsError !== null
      ? EMPTY_CROSS_REFERENCES
      : assignCrossReferencesToComments(comments, crossReferences)
          .descriptionCrossReferences;
  const commentsCount =
    commentsAreLoading || commentsError !== null ? null : comments.length;
  const commitsCount =
    commitsAreLoading || commitsError !== null ? null : commits.length;
  const descriptionInitiallyCollapsed =
    commentsError === null && bodyError === null && comments.length > 0;
  const formatReferenceFallbackText = (
    url: string,
    labelPrefix: string,
  ): string => {
    const reference = parseGitHubReferenceUrl(url);
    return reference === null ? url : `${labelPrefix}#${reference.number}`;
  };
  const relatedPullRequestLabel = (url: string): string =>
    formatReferenceFallbackText(url, 'PR ');
  const dependedIssueUrlEntries: { url: string; occurrenceKey: string }[] = [];
  const dependedIssueUrlOccurrenceCountByUrl = new Map<string, number>();
  for (const url of item.dependedIssueUrls) {
    const occurrence = dependedIssueUrlOccurrenceCountByUrl.get(url) ?? 0;
    dependedIssueUrlOccurrenceCountByUrl.set(url, occurrence + 1);
    dependedIssueUrlEntries.push({
      url,
      occurrenceKey: `${url}#${occurrence}`,
    });
  }
  useEffect(() => {
    [
      crossReferencesError,
      stateError,
      pullRequestStatusError,
      relatedPullRequestsError,
      filesError,
      commitsError,
    ]
      .filter((message): message is string => message !== null)
      .forEach((message) => {
        console.warn(message);
      });
  }, [
    crossReferencesError,
    stateError,
    pullRequestStatusError,
    relatedPullRequestsError,
    filesError,
    commitsError,
  ]);
  const mergeableChips: {
    url: string;
    mergeableStatus: ConsoleMergeableStatus;
  }[] =
    item.isPr && pullRequestStatus?.found
      ? [{ url: item.url, mergeableStatus: pullRequestStatus.mergeableStatus }]
      : [];

  return (
    <article ref={detailRef} className="console-detail">
      <div className="console-detail-header">
        <h2 className="console-detail-title">
          <ConsoleItemIcon
            isPr={item.isPr}
            state={resolvedState}
            merged={merged}
            isDraft={false}
            stateReason={resolvedStateReason}
          />
          {onTitleRename != null ? (
            <ConsoleItemTitleEditor
              title={item.title}
              onTitleRename={onTitleRename}
            />
          ) : (
            <span className="console-detail-title-text">{item.title}</span>
          )}
          <span className="console-detail-number">
            {item.isPr ? `PR #${item.number}` : `#${item.number}`}
          </span>
        </h2>

        <div className="console-detail-topline">
          {displayStatus !== null && statusPalette !== null && (
            <span
              className="console-detail-status-chip"
              style={{
                color: statusPalette.fg,
                borderColor: statusPalette.border,
                backgroundColor: statusPalette.bg,
              }}
            >
              {displayStatus.name}
            </span>
          )}
          {item.agent !== null && item.agent !== '' && (
            <span className="console-detail-agent-chip">{item.agent}</span>
          )}
          {storyName !== null && (
            <span className="console-storytag">
              <span
                className="console-story-dot"
                style={{ backgroundColor: storyPalette.dot }}
              />
              {storyName}
            </span>
          )}
          {item.isPr && pullRequestStatus?.found && (
            <ConsolePullRequestStatusBadges
              ciStatusAvailability="AVAILABLE"
              isPassedAllCiJob={pullRequestStatus.isPassedAllCiJob}
              isCiStateSuccess={pullRequestStatus.isCiStateSuccess}
              isBranchOutOfDate={pullRequestStatus.isBranchOutOfDate}
              missingRequiredCheckNames={
                pullRequestStatus.missingRequiredCheckNames
              }
            />
          )}
          {!item.isPr &&
            relatedPullRequests.map((related) => (
              <span
                key={related.pullRequest.url}
                className="console-related-pr-group"
              >
                {relatedPullRequests.length > 1 && (
                  <span className="console-related-pr-label">
                    {relatedPullRequestLabel(related.pullRequest.url)}
                  </span>
                )}
                <ConsolePullRequestStatusBadges
                  ciStatusAvailability={
                    related.pullRequest.ciStatusAvailability
                  }
                  isPassedAllCiJob={related.pullRequest.isPassedAllCiJob}
                  isCiStateSuccess={related.pullRequest.isCiStateSuccess}
                  isBranchOutOfDate={related.pullRequest.isBranchOutOfDate}
                  missingRequiredCheckNames={
                    related.pullRequest.missingRequiredCheckNames
                  }
                />
                <ConsolePullRequestMergeableChip
                  mergeableStatus={related.pullRequest.mergeableStatus}
                />
              </span>
            ))}
          {mergeableChips.map((chip) => (
            <ConsolePullRequestMergeableChip
              key={chip.url}
              mergeableStatus={chip.mergeableStatus}
            />
          ))}
          {closedStateLabel !== null && (
            <span className="console-detail-closed-label">
              {closedStateLabel}
            </span>
          )}
        </div>

        {item.dependedIssueUrls.length > 0 && (
          <div className="console-detail-depended-issue-url">
            <span className="console-detail-depended-issue-url-label">
              Depended Issue URL
            </span>
            {dependedIssueUrlEntries.map(({ url, occurrenceKey }) => {
              const fallbackText = formatReferenceFallbackText(url, '');
              return (
                <span
                  key={occurrenceKey}
                  className="console-detail-depended-issue-url-link"
                >
                  {renderReferenceLink?.(url, fallbackText) ?? (
                    <a
                      className="console-markdown-reference console-markdown-reference-plain"
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {fallbackText}
                    </a>
                  )}
                </span>
              );
            })}
          </div>
        )}

        <div
          className="console-detail-subbar"
          title={
            [
              stateError,
              crossReferencesError,
              pullRequestStatusError,
              relatedPullRequestsError,
              filesError,
              commitsError,
            ]
              .filter((value): value is string => value !== null)
              .join('; ') || undefined
          }
        >
          <a
            href={item.url}
            className="console-detail-link"
            target="_blank"
            rel="noopener noreferrer"
          >
            #{item.number}
          </a>
          <span className="console-detail-repo">{item.repo}</span>
          <span
            className="console-detail-createdat"
            title={formatFullTimestamp(item.createdAt)}
          >
            opened <ConsoleRelativeTime iso={item.createdAt} now={now} />
          </span>
          <ConsoleCopyUrlButton url={item.url} />
          {item.labels.map((label) => (
            <span key={label} className="console-label-chip">
              {label}
            </span>
          ))}
        </div>
      </div>

      <div className="console-detail-body">
        <ConsolePanel
          key={descriptionInitiallyCollapsed ? 'desc-collapsed' : 'desc-open'}
          title="Description"
          defaultCollapsed={descriptionInitiallyCollapsed}
          headerAction={
            <a
              href={item.url}
              className="console-panel-open-link"
              target="_blank"
              rel="noopener noreferrer"
            >
              open
            </a>
          }
        >
          {descriptionCrossReferences.length > 0 && (
            <ConsoleCrossReferenceList
              references={descriptionCrossReferences}
              currentNameWithOwner={nameWithOwnerOfIssueUrl(item.url)}
              now={now}
            />
          )}
          {bodyError !== null ? (
            <p className="console-detail-body-notloaded" title={bodyError}>
              Not loaded. Fetch failed.
            </p>
          ) : bodyIsLoading && bodyIsReadingStoredCopy ? (
            <div className="console-detail-body-reading-stored-copy" />
          ) : bodyIsLoading ? (
            <p className="console-detail-body-loading">
              Loading description...
            </p>
          ) : (
            <ConsoleMarkdownContent
              body={body}
              deferRendering={commentsAreLoading && bodyIsLoading}
              buildImageProxyUrl={buildImageProxyUrl}
              itemUrl={itemUrl}
              renderReferenceLink={renderReferenceLink}
              repoContext={repoContext}
              onCheckboxToggle={onBodyCheckboxToggle}
              attachmentKinds={attachmentKinds}
              mermaidFrameDocument={mermaidFrameDocument}
            />
          )}
        </ConsolePanel>

        {item.isPr && (
          <ConsolePanel title="Changed files" count={filesCount}>
            <ConsoleChangedFileList
              files={files}
              isLoading={filesAreLoading}
              error={filesError}
              onAddInlineComment={onAddInlineComment}
            />
          </ConsolePanel>
        )}

        <ConsolePanel title="Comments" count={commentsCount}>
          <ConsoleCommentList
            comments={comments}
            crossReferences={crossReferences}
            isLoading={commentsAreLoading}
            isReadingStoredCopy={commentsAreReadingStoredCopy}
            error={commentsError}
            now={now}
            buildImageProxyUrl={buildImageProxyUrl}
            itemUrl={item.url}
            renderReferenceLink={renderReferenceLink}
            repoContext={repoContext}
            persistenceKey={item.url}
            issueUrl={item.url}
            issueTitle={item.title}
            storyEntries={storyEntries}
            agentOptions={agentOptions}
            onCreateIssueFromComment={onCreateIssueFromComment}
            createTaskBridge={createTaskBridge}
            onCommentCheckboxToggle={onCommentCheckboxToggle}
            oldestCount={commentFoldSettings?.oldestCount}
            latestCount={commentFoldSettings?.latestCount}
            attachmentKinds={attachmentKinds}
            mermaidFrameDocument={mermaidFrameDocument}
          />
        </ConsolePanel>

        {item.isPr && (
          <ConsolePanel title="Commits" count={commitsCount} defaultCollapsed>
            <ConsoleCommitList
              commits={commits}
              isLoading={commitsAreLoading}
              error={commitsError}
              now={now}
            />
          </ConsolePanel>
        )}

        {!item.isPr &&
          relatedPullRequests.map((related) => (
            <div key={`${related.pullRequest.url}-wrapper`}>
              <ConsolePullRequestDetail
                key={related.pullRequest.url}
                pullRequest={related.pullRequest}
                body={related.pullRequest.summary?.body ?? ''}
                bodyIsLoading={false}
                files={related.files}
                filesAreLoading={related.filesAreLoading}
                filesError={related.filesError}
                commits={related.commits}
                commitsAreLoading={related.commitsAreLoading}
                commitsError={related.commitsError}
                now={now}
                buildImageProxyUrl={buildImageProxyUrl}
                renderReferenceLink={renderReferenceLink}
                onAddInlineComment={onAddInlineComment}
                mermaidFrameDocument={mermaidFrameDocument}
              />
            </div>
          ))}
      </div>

      <div className="console-detail-dock">
        <div className="console-detail-dock-composer">{commentComposer}</div>
        <div className="console-actionbar">{operationBar}</div>
      </div>
    </article>
  );
};
