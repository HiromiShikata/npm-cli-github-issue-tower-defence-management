import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import type { ImageProxyUrlBuilder } from '../../lib/imageProxy';
import { parseGitHubReferenceUrl } from '../../logic/references';
import type {
  ConsoleChangedFile,
  ConsoleCommit,
  ConsoleRelatedPullRequest,
} from '../../logic/types';
import type { ConsoleReferenceLinkRenderer } from '../content/ConsoleMarkdownContent';
import { ConsoleMarkdownContent } from '../content/ConsoleMarkdownContent';
import { ConsolePanel } from '../layout/ConsolePanel';
import { ConsoleChangedFileList } from './ConsoleChangedFileList';
import { ConsoleCommitList } from './ConsoleCommitList';
import { ConsoleCopyUrlButton } from './ConsoleCopyUrlButton';
import type { ConsoleAddInlineComment } from './ConsoleFileDiff';
import { ConsolePullRequestMergeableChip } from './ConsolePullRequestMergeableChip';
import { ConsolePullRequestStatusBadges } from './ConsolePullRequestStatusBadges';

export type ConsolePullRequestSectionProps = {
  pullRequest: ConsoleRelatedPullRequest;
  body: string;
  bodyIsLoading: boolean;
  files: ConsoleChangedFile[];
  filesAreLoading: boolean;
  filesError: string | null;
  commits: ConsoleCommit[];
  commitsAreLoading: boolean;
  commitsError: string | null;
  now?: number;
  buildImageProxyUrl?: ImageProxyUrlBuilder;
  renderReferenceLink?: ConsoleReferenceLinkRenderer;
  onAddInlineComment?: ConsoleAddInlineComment;
  mermaidFrameDocument?: MermaidFrameDocumentState;
};

export const ConsolePullRequestDetail = ({
  pullRequest,
  body,
  bodyIsLoading,
  files,
  filesAreLoading,
  filesError,
  commits,
  commitsAreLoading,
  commitsError,
  now,
  buildImageProxyUrl,
  renderReferenceLink,
  onAddInlineComment,
  mermaidFrameDocument,
}: ConsolePullRequestSectionProps) => {
  const summary = pullRequest.summary;
  const pullRequestReference = parseGitHubReferenceUrl(pullRequest.url);
  const repoContext =
    pullRequestReference === null
      ? undefined
      : {
          owner: pullRequestReference.owner,
          repo: pullRequestReference.repo,
        };
  const filesCount =
    filesAreLoading || filesError !== null ? null : files.length;
  const commitsCount =
    commitsAreLoading || commitsError !== null ? null : commits.length;
  return (
    <>
      <div className="console-pr-header">
        <a
          href={pullRequest.url}
          className="console-pr-section-title"
          target="_blank"
          rel="noopener noreferrer"
        >
          {summary?.title ?? pullRequest.url}
        </a>
        {pullRequest.isDraft && (
          <span className="console-pr-section-state">draft</span>
        )}
        <ConsolePullRequestMergeableChip
          mergeableStatus={pullRequest.mergeableStatus}
        />
        <ConsolePullRequestStatusBadges
          ciStatusAvailability={pullRequest.ciStatusAvailability}
          isPassedAllCiJob={pullRequest.isPassedAllCiJob}
          isCiStateSuccess={pullRequest.isCiStateSuccess}
          isBranchOutOfDate={pullRequest.isBranchOutOfDate}
          missingRequiredCheckNames={pullRequest.missingRequiredCheckNames}
        />
        <a
          href={pullRequest.url}
          className="console-panel-open-link"
          target="_blank"
          rel="noopener noreferrer"
        >
          open
        </a>
        <ConsoleCopyUrlButton url={pullRequest.url} label="Copy PR URL" />
        <div className="console-pr-statbar">
          {pullRequestReference !== null && (
            <span className="console-pr-repo">
              {pullRequestReference.owner}/{pullRequestReference.repo}
            </span>
          )}
          {pullRequest.branchName !== null && (
            <span className="console-pr-branch">{pullRequest.branchName}</span>
          )}
          {summary !== null && (
            <>
              <span className="console-pr-add">+{summary.additions}</span>
              <span className="console-pr-del">-{summary.deletions}</span>
              <span className="console-pr-files-count">
                {summary.changedFiles} files
              </span>
            </>
          )}
        </div>
      </div>
      <ConsolePanel title="Description">
        {bodyIsLoading ? (
          <p className="console-pr-body-loading">Loading description...</p>
        ) : (
          <ConsoleMarkdownContent
            body={summary?.body ?? body}
            buildImageProxyUrl={buildImageProxyUrl}
            renderReferenceLink={renderReferenceLink}
            repoContext={repoContext}
            mermaidFrameDocument={mermaidFrameDocument}
          />
        )}
      </ConsolePanel>
      <ConsolePanel title="Changed files" count={filesCount}>
        <ConsoleChangedFileList
          files={files}
          isLoading={filesAreLoading}
          error={filesError}
          buildImageProxyUrl={buildImageProxyUrl}
          onAddInlineComment={onAddInlineComment}
        />
      </ConsolePanel>
      <ConsolePanel title="Commits" count={commitsCount} defaultCollapsed>
        <ConsoleCommitList
          commits={commits}
          isLoading={commitsAreLoading}
          error={commitsError}
          now={now}
        />
      </ConsolePanel>
    </>
  );
};
