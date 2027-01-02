import type { Issue } from '../../../../../../../domain/entities/Issue';
import type { Project } from '../../../../../../../domain/entities/Project';
import { AWAITING_WORKSPACE_STATUS_NAME } from '../../../../../../../domain/entities/WorkflowStatus';
import { IssueCloseOutcomeConfirmUseCase } from '../../../../../../../domain/usecases/IssueCloseOutcomeConfirmUseCase';
import { AUTO_STATUS_CHECK_CONFLICT_MESSAGE } from '../../../../../../../domain/usecases/autoStatusCheckComments';
import {
  createActionMarkerLine,
  type IssueRepository,
} from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type {
  ConsoleOperation,
  ConsoleOperationKindName,
  ConsoleOperationOutcome,
  ConsoleOperationValue,
} from '../../domain/consoleOperation';
import {
  consoleOperationLedgerRecordUploadedAttachment,
  consoleOperationLedgerUploadedAttachment,
} from '../../domain/consoleOperation';
import type { ConsoleOperationApplicationState } from '../../usecase/adapter-interface/consoleOperationApplier';
import type { ConsoleOperationKindApplierFactory } from './githubConsoleOperationApplierContext';
import type { GitHubConsoleOperationApplierContext } from './githubConsoleOperationApplierContext';
import { withConsoleProjectLedgerLock } from '../../usecase/consoleProjectLedgerLock';

const kinds: readonly ConsoleOperationKindName[] = [
  'Close',
  'Review',
  'Triage',
  'Comment',
  'DeleteAllComments',
  'AttachmentUpload',
  'ReviewComment',
  'CreateIssue',
  'CreateWorkflowIssue',
  'CreateTaskStatus',
  'IssueRename',
  'IssueBodyUpdate',
  'IssueCommentBodyUpdate',
  'ClientDiagnosticsBatch',
];

const uploadedAttachmentByRepository = new WeakMap<
  IssueRepository,
  Map<string, string>
>();

const rejected = (
  reason:
    | 'projectItemClosedElsewhere'
    | 'projectItemNotFound'
    | 'operationNotApplicable',
): ConsoleOperationOutcome => ({ kind: 'rejected', reason });

class OperationNotApplicableError extends Error {}

const markerOf = (operation: ConsoleOperation): string =>
  createActionMarkerLine(operation.operationId);

const marked = (body: string, operation: ConsoleOperation): string =>
  `${body}\n${markerOf(operation)}`;

const isPullRequestUrl = (url: string): boolean => /\/pull\/\d+$/.test(url);

const isHeadChangedRejectionError = (error: unknown): boolean =>
  error instanceof Error && error.message.includes('HTTP 409');

const parseIssueUrl = (
  url: string,
): { org: string; repo: string; number: number } | null => {
  const match =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:issues|pull)\/(\d+)$/.exec(
      url,
    );
  if (match === null) return null;
  return { org: match[1], repo: match[2], number: Number(match[3]) };
};

const positiveCommentId = (value: string): number | null => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
};

type CheckboxLine = { lineIndex: number; text: string; checked: boolean };

const checkboxLines = (source: string): CheckboxLine[] => {
  const result: CheckboxLine[] = [];
  let fence: string | null = null;
  source
    .replace(/\r\n/g, '\n')
    .split('\n')
    .forEach((line, lineIndex) => {
      const trimmed = line.trim();
      if (fence !== null) {
        if (trimmed.startsWith(fence)) fence = null;
        return;
      }
      const opening = /^(\`{3,}|~{3,})/.exec(trimmed);
      if (opening !== null) {
        fence = opening[1];
        return;
      }
      const match = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](.*)$/.exec(line);
      if (match !== null)
        result.push({
          lineIndex,
          text: match[3],
          checked: match[2].toLowerCase() === 'x',
        });
    });
  return result;
};

const mergeCheckboxChanges = (
  serverBody: string,
  previousBody: string,
  requestedBody: string,
): string | null => {
  const server = serverBody.replace(/\r\n/g, '\n');
  const previous = previousBody.replace(/\r\n/g, '\n');
  const requested = requestedBody.replace(/\r\n/g, '\n');
  if (server === requested) return serverBody;
  if (server === previous) return requestedBody;
  const previousLines = previous.split('\n');
  const requestedLines = requested.split('\n');
  if (previousLines.length !== requestedLines.length) return null;
  const before = checkboxLines(previous);
  const after = checkboxLines(requested);
  if (before.length !== after.length) return null;
  const ordinals = new Map<string, number>();
  const changes: Array<{ text: string; ordinal: number; checked: boolean }> =
    [];
  for (let index = 0; index < before.length; index += 1) {
    const left = before[index];
    const right = after[index];
    if (left === undefined || right === undefined || left.text !== right.text)
      return null;
    const ordinal = ordinals.get(left.text) ?? 0;
    ordinals.set(left.text, ordinal + 1);
    if (left.checked !== right.checked)
      changes.push({ text: left.text, ordinal, checked: right.checked });
  }
  const withoutMarks = (lines: string[], records: CheckboxLine[]): string => {
    const byLine = new Map(records.map((record) => [record.lineIndex, record]));
    return lines
      .map((line, lineIndex) =>
        byLine.has(lineIndex) ? line.replace(/\[[ xX]\]/, '[ ]') : line,
      )
      .join('\n');
  };
  if (
    withoutMarks(previousLines, before) !== withoutMarks(requestedLines, after)
  )
    return null;
  const serverLines = server.split('\n');
  const current = checkboxLines(server);
  for (const change of changes) {
    let ordinal = 0;
    const target = current.find((record) => {
      if (record.text !== change.text) return false;
      const matches = ordinal === change.ordinal;
      ordinal += 1;
      return matches;
    });
    if (target === undefined) return null;
    const line = serverLines[target.lineIndex] ?? '';
    serverLines[target.lineIndex] = line.replace(
      /\[([ xX])\]/,
      `[${change.checked ? 'x' : ' '}]`,
    );
  }
  const merged = serverLines.join('\n');
  return merged === server ? serverBody : merged;
};

const serverValueChanged = (): ConsoleOperationOutcome => ({
  kind: 'rejected',
  reason: 'serverValueChanged',
});

const hasMarker = (body: string, operation: ConsoleOperation): boolean =>
  body.includes(markerOf(operation));

const statusId = (project: Project, name: string): string | null => {
  if (project.status === null) return null;
  const option = project.status.statuses.find(
    (status) => status.name.toLowerCase() === name.toLowerCase(),
  );
  return option?.id ?? null;
};

const issueForStatus = async (
  repository: IssueRepository,
  url: string,
): Promise<Issue | null> => repository.getIssueByUrlForWritePreRead(url);

const updateAwaitingWorkspace = async (
  repository: IssueRepository,
  project: Project,
  url: string,
): Promise<void> => {
  const id = statusId(project, AWAITING_WORKSPACE_STATUS_NAME);
  const issue = await issueForStatus(repository, url);
  if (id === null || issue === null) throw new OperationNotApplicableError();
  await repository.updateStatus(project, issue, id);
};

const targetLocation = async (
  context: GitHubConsoleOperationApplierContext,
  projectCode: string,
  operation: ConsoleOperation,
): Promise<
  | {
      kind: 'found';
      project: Project;
      url: string;
      isPullRequest: boolean;
      repository: IssueRepository;
    }
  | { kind: 'rejected'; outcome: ConsoleOperationOutcome }
> => {
  const project = await context.resolveProject(projectCode);
  if (project === null)
    return { kind: 'rejected', outcome: rejected('projectItemNotFound') };
  if (operation.projectItemId === null)
    return { kind: 'rejected', outcome: rejected('projectItemNotFound') };
  const located = await context.projectItemLocator.locate(
    projectCode,
    operation.projectItemId,
  );
  if (located.kind !== 'found')
    return { kind: 'rejected', outcome: rejected('projectItemNotFound') };
  return {
    kind: 'found',
    project,
    url: located.location.url,
    isPullRequest: located.location.isPullRequest,
    repository: context.resolveContentRepository(located.location.url),
  };
};

const reviewPullRequest = async (
  repository: IssueRepository,
  url: string,
  includeClosed: boolean,
): Promise<string | null> => {
  if (isPullRequestUrl(url)) return url;
  const pullRequests = await repository.findRelatedOpenPRs(url, {
    includeClosedPullRequests: includeClosed,
    includeCiStatusUnavailable: true,
  });
  return pullRequests[0]?.url ?? null;
};

const relatedPullRequests = async (
  repository: IssueRepository,
  url: string,
  includeClosed: boolean,
): Promise<readonly string[]> => {
  if (isPullRequestUrl(url)) return [url];
  const pullRequests = await repository.findRelatedOpenPRs(url, {
    includeClosedPullRequests: includeClosed,
    includeCiStatusUnavailable: true,
  });
  return pullRequests.map((pullRequest) => pullRequest.url);
};

const commentExists = async (
  repository: IssueRepository,
  url: string,
  operation: ConsoleOperation,
): Promise<boolean> =>
  (await repository.getIssueOrPullRequestComments(url)).some((comment) =>
    hasMarker(comment.body, operation),
  );

const exactCommentExists = async (
  repository: IssueRepository,
  url: string,
  body: string,
): Promise<boolean> =>
  (await repository.getIssueOrPullRequestComments(url)).some(
    (comment) => comment.body === body,
  );

const reviewCommentExists = async (
  repository: IssueRepository,
  url: string,
  operation: ConsoleOperation,
): Promise<boolean> =>
  (await repository.listPullRequestReviewComments(url)).some((comment) =>
    hasMarker(comment.body, operation),
  );

const applyTriageSnooze = async (
  context: GitHubConsoleOperationApplierContext,
  repository: IssueRepository,
  project: Project,
  url: string,
  operation: ConsoleOperation,
  value: Extract<ConsoleOperationValue, { kind: 'Triage' }>,
): Promise<void> => {
  const issue = await issueForStatus(repository, url);
  if (issue === null) throw new OperationNotApplicableError();
  const now = context.now();
  const hourSteps: Record<string, number> = {
    snooze1Hour: 1,
    snooze3Hours: 3,
    snooze6Hours: 6,
  };
  if (hourSteps[value.triageAction] !== undefined) {
    if (project.nextActionHour === null)
      throw new OperationNotApplicableError();
    const rawHour = now.getUTCHours() + hourSteps[value.triageAction];
    const projectWithNextActionHour = {
      ...project,
      nextActionHour: project.nextActionHour,
    };
    await repository.updateNextActionHour(
      projectWithNextActionHour,
      issue,
      rawHour % 24,
    );
    if (rawHour >= 24) {
      const tomorrow = new Date(now);
      tomorrow.setUTCHours(0, 0, 0, 0);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      await repository.updateNextActionDate(
        url,
        project,
        tomorrow,
        operation.projectItemId ?? undefined,
      );
    }
  } else if (value.triageAction === 'snooze1Month') {
    const targetMonth = now.getUTCMonth() + 1;
    const lastDay = new Date(
      Date.UTC(now.getUTCFullYear(), targetMonth + 1, 0),
    ).getUTCDate();
    await repository.updateNextActionDate(
      url,
      project,
      new Date(
        Date.UTC(
          now.getUTCFullYear(),
          targetMonth,
          Math.min(now.getUTCDate(), lastDay),
        ),
      ),
      operation.projectItemId ?? undefined,
    );
  } else {
    const days: Record<string, number> = {
      snooze1Day: 1,
      snooze2Days: 2,
      snooze3Days: 3,
      snooze5Days: 5,
      snooze1Week: 7,
    };
    await repository.updateNextActionDate(
      url,
      project,
      new Date(now.getTime() + days[value.triageAction] * 86400000),
      operation.projectItemId ?? undefined,
    );
  }
  if (
    value.commentBody !== null &&
    !(await commentExists(repository, url, operation))
  )
    await repository.createCommentByUrl(
      url,
      marked(value.commentBody, operation),
    );
};

const applyCreateIssue = async (
  context: GitHubConsoleOperationApplierContext,
  project: Project,
  operation: ConsoleOperation,
  value: Extract<
    ConsoleOperationValue,
    { kind: 'CreateIssue' | 'CreateWorkflowIssue' }
  >,
): Promise<void> => {
  const isRepositoryConfigured = context.isRepositoryConfigured;
  if (isRepositoryConfigured === undefined)
    throw new OperationNotApplicableError();
  const parts = value.nameWithOwner.split('/');
  if (
    parts.length !== 2 ||
    parts[0] === '' ||
    parts[1] === '' ||
    !isRepositoryConfigured(parts[0], parts[1])
  )
    throw new OperationNotApplicableError();
  const storyField = project.story;
  if (value.kind === 'CreateIssue' && value.storyName !== null) {
    if (storyField === null) throw new OperationNotApplicableError();
    const story = storyField.stories.find(
      (option) => option.name === value.storyName,
    );
    if (story === undefined) throw new OperationNotApplicableError();
  }
  const repository = context.resolveContentRepository(
    `https://github.com/${value.nameWithOwner}/issues/0`,
  );
  const login = await repository.getAuthenticatedUserLogin();
  const title = value.kind === 'CreateIssue' ? value.title : value.title.trim();
  const body =
    value.kind === 'CreateIssue'
      ? `${value.body}${value.referenceUrl === null ? '' : `\nRelated: ${value.referenceUrl}`}`
      : value.body;
  const effectiveTitle = title.slice(0, 256);
  const effectiveBody = title.length > 256 ? `${title}\n\n${body}` : body;
  const createdBody = marked(effectiveBody, operation);
  const matches = await repository.listIssuesCreatedSince({
    owner: parts[0],
    repositoryName: parts[1],
    creator: login,
    title: effectiveTitle,
    actionId: operation.operationId,
    createdNotBeforeMs: 0,
  });
  let url =
    matches.find((item) => item.body.includes(markerOf(operation)))?.url ??
    null;
  if (url === null) {
    const number = await repository.createNewIssue(
      parts[0],
      parts[1],
      effectiveTitle,
      createdBody,
      value.kind === 'CreateIssue' ? [login] : [],
      [],
    );
    url = `https://github.com/${value.nameWithOwner}/issues/${number}`;
  }
  if (value.kind === 'CreateIssue') {
    await repository.addIssueToProject(project, url);
    const added = await repository.get(url, project);
    if (added === null)
      throw new Error('created issue was not found on project');
    if (value.storyName !== null) {
      if (storyField === null) throw new OperationNotApplicableError();
      const story = storyField.stories.find(
        (option) => option.name === value.storyName,
      );
      if (story === undefined) throw new OperationNotApplicableError();
      await repository.updateStory(
        { ...project, story: storyField },
        added,
        story.id,
      );
    }
    if (value.agentOptionId !== null)
      await repository.setIssueAgentField(url, project, value.agentOptionId);
  }
};

const applyOperation = async (
  context: GitHubConsoleOperationApplierContext,
  projectCode: string,
  operation: ConsoleOperation,
): Promise<ConsoleOperationOutcome> => {
  const value = operation.value;
  const kind = value?.kind ?? operation.kind;
  if (!kinds.includes(kind))
    return { kind: 'unsupportedKind', operationKind: operation.kind };
  if (
    (kind === 'AttachmentUpload' ||
      kind === 'CreateIssue' ||
      kind === 'CreateWorkflowIssue') &&
    (kind === 'AttachmentUpload'
      ? context.attachmentRepository
      : context.isRepositoryConfigured) === undefined
  )
    return { kind: 'unsupportedKind', operationKind: operation.kind };
  if (kind === 'ClientDiagnosticsBatch') {
    if (value?.kind !== 'ClientDiagnosticsBatch')
      throw new OperationNotApplicableError();
    const receivedAt = context.now().toISOString();
    for (const event of value.events)
      context.writeLogLine(
        `[console-client-diagnostic] ${JSON.stringify({ receivedAt, ...event })}`,
      );
    return { kind: 'applied' };
  }
  if (kind === 'CreateTaskStatus') {
    context.logError(
      new Error(
        `CreateTaskStatus rejected: the V2 server does not create the task yet (${projectCode})`,
      ),
    );
    return rejected('operationNotApplicable');
  }
  if (kind === 'CreateIssue' || kind === 'CreateWorkflowIssue') {
    if (value?.kind !== kind) throw new OperationNotApplicableError();
    const project = await context.resolveProject(projectCode);
    if (project === null) return rejected('projectItemNotFound');
    await applyCreateIssue(context, project, operation, value);
    return { kind: 'applied' };
  }
  const target = await targetLocation(context, projectCode, operation);
  if (target.kind === 'rejected') return target.outcome;
  const { repository, project, url, isPullRequest } = target;
  if (kind === 'Close') {
    if (value?.kind !== 'Close') throw new OperationNotApplicableError();
    const state = await repository.getIssueOrPullRequestState(url);
    if (value.isClosed) {
      if (state.merged) return rejected('projectItemClosedElsewhere');
      if (state.state.toLowerCase() === 'closed') {
        if (
          !isPullRequest &&
          state.stateReason ===
            (value.closeReason === 'notPlanned' ? 'not_planned' : 'completed')
        )
          return { kind: 'applied' };
        if (isPullRequest) return { kind: 'applied' };
        return rejected('projectItemClosedElsewhere');
      }
      if (isPullRequest) await repository.closePullRequest(url);
      else
        await new IssueCloseOutcomeConfirmUseCase(repository).run(
          url,
          value.closeReason === 'notPlanned' ? 'not_planned' : 'completed',
        );
    } else if (state.state.toLowerCase() !== 'open')
      await repository.reopenIssueByUrl(url);
    return { kind: 'applied' };
  }
  if (kind === 'Comment') {
    if (value?.kind !== 'Comment') throw new OperationNotApplicableError();
    if (!(await commentExists(repository, url, operation)))
      await repository.createCommentByUrl(
        url,
        marked(value.commentBody, operation),
      );
    return { kind: 'applied' };
  }
  if (kind === 'DeleteAllComments') {
    await repository.deleteAllCommentsByUrl(url);
    return { kind: 'applied' };
  }
  if (kind === 'AttachmentUpload') {
    if (value?.kind !== 'AttachmentUpload')
      throw new OperationNotApplicableError();
    const attachmentRepository = context.attachmentRepository;
    if (attachmentRepository === undefined)
      throw new OperationNotApplicableError();
    if (await commentExists(repository, url, operation))
      return { kind: 'applied' };
    const operationLedgerRepository = context.operationLedgerRepository;
    const repositoryUploadedAttachments =
      uploadedAttachmentByRepository.get(repository) ??
      new Map<string, string>();
    uploadedAttachmentByRepository.set(
      repository,
      repositoryUploadedAttachments,
    );
    let markdown =
      operationLedgerRepository === undefined
        ? (repositoryUploadedAttachments.get(operation.operationId) ?? null)
        : (consoleOperationLedgerUploadedAttachment(
            await operationLedgerRepository.load(projectCode),
            operation,
          )?.markdown ?? null);
    if (markdown === null) {
      const uploadResult = await attachmentRepository.uploadAttachment({
        issueOrPullRequestUrl: url,
        fileName: value.fileName,
        content: Buffer.from(value.contentBase64, 'base64'),
      });
      markdown =
        typeof uploadResult === 'string'
          ? uploadResult
          : uploadResult[0]?.status === 'uploaded'
            ? uploadResult[0].markdown
            : null;
      if (markdown === null) throw new Error('attachment upload failed');
      const attachmentMarkdown = markdown;
      if (operationLedgerRepository !== undefined) {
        await withConsoleProjectLedgerLock(projectCode, async () => {
          const ledger = await operationLedgerRepository.load(projectCode);
          const result = consoleOperationLedgerRecordUploadedAttachment(
            ledger,
            operation,
            { markdown: attachmentMarkdown },
          );
          if (result.kind === 'noApplyingEntry')
            throw new Error('operation ledger entry is not applying');
          await operationLedgerRepository.save(projectCode, result.ledger);
        });
      } else repositoryUploadedAttachments.set(operation.operationId, markdown);
    }
    if (await commentExists(repository, url, operation))
      return { kind: 'applied' };
    try {
      await repository.createCommentByUrl(url, marked(markdown, operation));
    } catch (error) {
      if (operationLedgerRepository === undefined)
        repositoryUploadedAttachments.delete(operation.operationId);
      throw error;
    }
    return { kind: 'applied' };
  }
  if (kind === 'IssueRename') {
    if (value?.kind !== 'IssueRename') throw new OperationNotApplicableError();
    const issue = await repository.getIssueByUrl(url, { bypassCache: true });
    if (issue === null) return rejected('projectItemNotFound');
    if (issue.title === value.newTitle) return { kind: 'applied' };
    if (issue.title !== value.previousTitle) return serverValueChanged();
    await repository.updateIssueTitle(issue, value.newTitle);
    return { kind: 'applied' };
  }
  if (kind === 'IssueBodyUpdate') {
    if (value?.kind !== 'IssueBodyUpdate')
      throw new OperationNotApplicableError();
    const parsed = parseIssueUrl(url);
    if (parsed === null) throw new OperationNotApplicableError();
    const current = await repository.getIssueOrPullRequestBody(url);
    const merged = mergeCheckboxChanges(
      current,
      value.previousBody,
      value.body,
    );
    if (merged === null) return serverValueChanged();
    if (merged !== current) await repository.updateIssueBody(parsed, merged);
    return { kind: 'applied' };
  }
  if (kind === 'IssueCommentBodyUpdate') {
    if (value?.kind !== 'IssueCommentBodyUpdate')
      throw new OperationNotApplicableError();
    const commentId = positiveCommentId(value.commentId);
    const parsed = parseIssueUrl(url);
    if (commentId === null || parsed === null)
      throw new OperationNotApplicableError();
    const current = (await repository.getIssueOrPullRequestComments(url)).find(
      (comment) => comment.id === commentId,
    );
    if (current === undefined) return rejected('projectItemNotFound');
    const merged = mergeCheckboxChanges(
      current.body,
      value.previousBody,
      value.body,
    );
    if (merged === null) return serverValueChanged();
    if (merged !== current.body)
      await repository.updateIssueCommentBody(
        { org: parsed.org, repo: parsed.repo, commentId },
        merged,
      );
    return { kind: 'applied' };
  }
  if (kind === 'ReviewComment') {
    if (value?.kind !== 'ReviewComment')
      throw new OperationNotApplicableError();
    if (!isPullRequest) throw new OperationNotApplicableError();
    if (!(await reviewCommentExists(repository, url, operation)))
      await repository.createPullRequestReviewComment(
        url,
        value.path,
        value.line,
        value.side,
        marked(value.body, operation),
      );
    return { kind: 'applied' };
  }
  if (kind === 'Review') {
    if (value?.kind !== 'Review') throw new OperationNotApplicableError();
    const prUrl = await reviewPullRequest(
      repository,
      url,
      value.reviewAction === 'totallyWrong',
    );
    if (prUrl === null) return rejected('projectItemClosedElsewhere');
    if (value.reviewAction === 'requestChanges') {
      if (value.commentBody === null) throw new OperationNotApplicableError();
      if (!(await commentExists(repository, prUrl, operation)))
        await repository.requestChangesWithInlineComment(
          prUrl,
          null,
          marked(value.commentBody, operation),
          null,
        );
      await updateAwaitingWorkspace(repository, project, url);
      return { kind: 'applied' };
    }
    const state = await repository.getIssueOrPullRequestState(prUrl);
    if (value.reviewAction === 'totallyWrong') {
      if (state.merged) return rejected('projectItemClosedElsewhere');
      if (
        value.commentBody !== null &&
        !(await commentExists(repository, prUrl, operation))
      )
        await repository.createCommentByUrl(
          prUrl,
          marked(value.commentBody, operation),
        );
      if (state.state.toLowerCase() !== 'closed')
        await repository.closePullRequest(prUrl);
      await updateAwaitingWorkspace(repository, project, url);
      return { kind: 'applied' };
    }
    if (state.merged) {
      await updateAwaitingWorkspace(repository, project, url);
      return { kind: 'applied' };
    }
    if (
      value.reviewAction === 'approveAndMerge' &&
      value.displayedHeadSha === undefined
    ) {
      context.logError(
        new Error(
          `approveAndMerge rejected: the operation carries no displayed head SHA (${prUrl})`,
        ),
      );
      return rejected('operationNotApplicable');
    }
    const open = await repository.getOpenPullRequest(prUrl);
    if (open === null) return rejected('projectItemClosedElsewhere');
    if (open.isConflicted) {
      if (!(await commentExists(repository, prUrl, operation)))
        await repository.createCommentByUrl(
          prUrl,
          marked(AUTO_STATUS_CHECK_CONFLICT_MESSAGE, operation),
        );
    } else {
      if (!open.isPassedAllCiJob)
        return { kind: 'rejected', reason: 'pullRequestNotMergeable' };
      const detail = await repository.getPullRequestDetail(prUrl);
      const login = await repository.getAuthenticatedUserLogin();
      const displayedHeadSha = value.displayedHeadSha;
      if (detail?.author !== login) {
        try {
          if (displayedHeadSha === undefined)
            await repository.approvePullRequest(prUrl);
          else await repository.approvePullRequest(prUrl, displayedHeadSha);
        } catch (error) {
          if (
            displayedHeadSha !== undefined &&
            isHeadChangedRejectionError(error)
          )
            return rejected('operationNotApplicable');
          if (error instanceof Error && error.message.includes('HTTP 422'))
            context.logError(error);
          else throw error;
        }
      }
      try {
        if (displayedHeadSha === undefined)
          await repository.mergePullRequest(prUrl);
        else await repository.mergePullRequest(prUrl, displayedHeadSha);
      } catch (error) {
        if (
          displayedHeadSha !== undefined &&
          isHeadChangedRejectionError(error)
        )
          return rejected('operationNotApplicable');
        if (
          error instanceof Error &&
          (error.message.includes('HTTP 409') ||
            error.message.includes('HTTP 405'))
        ) {
          if (!(await commentExists(repository, prUrl, operation)))
            await repository.createCommentByUrl(
              prUrl,
              marked(AUTO_STATUS_CHECK_CONFLICT_MESSAGE, operation),
            );
        } else if (
          error instanceof Error &&
          error.message.includes('403') &&
          error.message.toLowerCase().includes('workflow')
        )
          return { kind: 'rejected', reason: 'pullRequestNotMergeable' };
        else throw error;
      }
    }
    await updateAwaitingWorkspace(repository, project, url);
    return { kind: 'applied' };
  }
  if (kind === 'Triage') {
    if (value?.kind !== 'Triage') throw new OperationNotApplicableError();
    if (value.triageAction !== 'unnecessary') {
      await applyTriageSnooze(
        context,
        repository,
        project,
        url,
        operation,
        value,
      );
      return { kind: 'applied' };
    }
    const prUrl = await reviewPullRequest(repository, url, false);
    if (prUrl === null) return rejected('projectItemClosedElsewhere');
    const state = await repository.getIssueOrPullRequestState(prUrl);
    if (state.merged) return rejected('projectItemClosedElsewhere');
    const issue = await repository.getIssueByUrlForWritePreRead(url);
    if (issue === null) return rejected('projectItemNotFound');
    if (!issue.labels.includes('chore'))
      await repository.updateLabels(issue, [...issue.labels, 'chore']);
    await updateAwaitingWorkspace(repository, project, url);
    if (
      value.commentBody !== null &&
      !(await exactCommentExists(
        repository,
        prUrl,
        marked(value.commentBody, operation),
      ))
    )
      await repository.createCommentByUrl(
        prUrl,
        marked(value.commentBody, operation),
      );
    if (
      typeof value.issueCommentBody === 'string' &&
      !(await exactCommentExists(
        repository,
        url,
        marked(value.issueCommentBody, operation),
      ))
    )
      await repository.createCommentByUrl(
        url,
        marked(value.issueCommentBody, operation),
      );
    if (state.state.toLowerCase() !== 'closed')
      await repository.closePullRequest(prUrl);
    return { kind: 'applied' };
  }
  throw new OperationNotApplicableError();
};

const readState = async (
  context: GitHubConsoleOperationApplierContext,
  projectCode: string,
  operation: ConsoleOperation,
): Promise<ConsoleOperationApplicationState> => {
  const value = operation.value;
  const kind = value?.kind ?? operation.kind;
  if (kind === 'CreateTaskStatus') return { kind: 'notApplied' };
  if (
    kind === 'ClientDiagnosticsBatch' ||
    (kind === 'Triage' &&
      value?.kind === 'Triage' &&
      value.triageAction !== 'unnecessary')
  )
    return { kind: 'notApplied' };
  if (kind === 'CreateIssue' || kind === 'CreateWorkflowIssue') {
    if (value?.kind !== kind) throw new OperationNotApplicableError();
    const parts = value.nameWithOwner.split('/');
    const isRepositoryConfigured = context.isRepositoryConfigured;
    if (isRepositoryConfigured === undefined)
      throw new OperationNotApplicableError();
    if (parts.length !== 2 || !isRepositoryConfigured(parts[0], parts[1]))
      throw new OperationNotApplicableError();
    const repository = context.resolveContentRepository(
      `https://github.com/${value.nameWithOwner}/issues/0`,
    );
    const isCreateIssue = value.kind === 'CreateIssue';
    const project = isCreateIssue
      ? await context.resolveProject(projectCode)
      : null;
    if (isCreateIssue) {
      if (project === null) throw new OperationNotApplicableError();
      if (
        value.storyName !== null &&
        (project.story === null ||
          project.story.stories.every(
            (option) => option.name !== value.storyName,
          ))
      )
        throw new OperationNotApplicableError();
    }
    const login = await repository.getAuthenticatedUserLogin();
    const title = (
      value.kind === 'CreateWorkflowIssue' ? value.title.trim() : value.title
    ).slice(0, 256);
    const matches = await repository.listIssuesCreatedSince({
      owner: parts[0],
      repositoryName: parts[1],
      creator: login,
      title,
      actionId: operation.operationId,
      createdNotBeforeMs: 0,
    });
    const created = matches.find((item) =>
      item.body.includes(markerOf(operation)),
    );
    if (created === undefined) return { kind: 'notApplied' };
    if (!isCreateIssue) return { kind: 'applied' };
    if (project === null) throw new OperationNotApplicableError();
    const added = await repository.get(created.url, project);
    if (added === null) return { kind: 'notApplied' };
    if (value.storyName !== null && added.story !== value.storyName)
      return { kind: 'notApplied' };
    if (
      value.agentOptionId !== null &&
      added.agent !==
        project.agent?.options.find(
          (option) => option.id === value.agentOptionId,
        )?.name
    )
      return { kind: 'notApplied' };
    return { kind: 'applied' };
  }
  const target = await targetLocation(context, projectCode, operation);
  if (target.kind === 'rejected') return { kind: 'unreadable' };
  const { repository, url } = target;
  if (kind === 'AttachmentUpload') {
    return (await commentExists(repository, url, operation))
      ? { kind: 'applied' }
      : { kind: 'notApplied' };
  }
  if (kind === 'Comment' || kind === 'ReviewComment') {
    if (kind === 'ReviewComment')
      return (await reviewCommentExists(repository, url, operation))
        ? { kind: 'applied' }
        : { kind: 'notApplied' };
    return (await commentExists(repository, url, operation))
      ? { kind: 'applied' }
      : { kind: 'notApplied' };
  }
  if (kind === 'Review') {
    if (value?.kind !== 'Review') return { kind: 'notApplied' };
    let reviews = await relatedPullRequests(
      repository,
      url,
      value.reviewAction === 'totallyWrong',
    );
    if (reviews.length === 0 && value.reviewAction === 'approveAndMerge')
      reviews = await relatedPullRequests(repository, url, true);
    if (reviews.length === 0) return { kind: 'notApplied' };
    if (value.reviewAction === 'approveAndMerge') {
      const item = await repository.getIssueByUrl(url, { bypassCache: true });
      if (
        item?.status?.toLowerCase() !==
        AWAITING_WORKSPACE_STATUS_NAME.toLowerCase()
      )
        return { kind: 'notApplied' };
      for (const review of reviews) {
        const state = await repository.getIssueOrPullRequestState(review);
        if (
          state.merged ||
          (await commentExists(repository, review, operation))
        )
          return { kind: 'applied' };
      }
      return { kind: 'notApplied' };
    }
    const review = reviews[0];
    const state = await repository.getIssueOrPullRequestState(review);
    if (value.reviewAction === 'requestChanges') {
      const item = await repository.getIssueByUrl(url, { bypassCache: true });
      return (await commentExists(repository, review, operation)) &&
        item?.status?.toLowerCase() ===
          AWAITING_WORKSPACE_STATUS_NAME.toLowerCase()
        ? { kind: 'applied' }
        : { kind: 'notApplied' };
    }
    const comments =
      value.commentBody === null ||
      (await commentExists(repository, review, operation));
    return state.state.toLowerCase() === 'closed' && !state.merged && comments
      ? { kind: 'applied' }
      : { kind: 'notApplied' };
  }
  if (kind === 'Triage') {
    if (value?.kind !== 'Triage' || value.triageAction !== 'unnecessary')
      return { kind: 'notApplied' };
    let reviews = await relatedPullRequests(repository, url, false);
    if (reviews.length === 0)
      reviews = await relatedPullRequests(repository, url, true);
    if (reviews.length === 0) return { kind: 'notApplied' };
    for (const review of reviews) {
      const state = await repository.getIssueOrPullRequestState(review);
      if (state.state.toLowerCase() !== 'closed' || state.merged) continue;
      const reviewComment =
        value.commentBody === null ||
        (await commentExists(repository, review, operation));
      const issueComment =
        value.issueCommentBody === null ||
        (await commentExists(repository, url, operation)) ||
        (await commentExists(repository, review, operation));
      if (reviewComment && issueComment) return { kind: 'applied' };
    }
    return { kind: 'notApplied' };
  }
  if (kind === 'DeleteAllComments')
    return (await repository.getIssueOrPullRequestComments(url)).length === 0
      ? { kind: 'applied' }
      : { kind: 'notApplied' };
  if (kind === 'Close') {
    if (value?.kind !== 'Close') throw new OperationNotApplicableError();
    const state = await repository.getIssueOrPullRequestState(url);
    const reason =
      value.closeReason === 'notPlanned' ? 'not_planned' : 'completed';
    return value.isClosed
      ? state.merged
        ? { kind: 'notApplied' }
        : state.state.toLowerCase() === 'closed' &&
            (target.isPullRequest || state.stateReason === reason)
          ? { kind: 'applied' }
          : { kind: 'notApplied' }
      : state.state.toLowerCase() === 'open'
        ? { kind: 'applied' }
        : { kind: 'notApplied' };
  }
  if (kind === 'IssueRename') {
    if (value?.kind !== 'IssueRename') throw new OperationNotApplicableError();
    const issue = await repository.getIssueByUrl(url, { bypassCache: true });
    return issue?.title === value.newTitle
      ? { kind: 'applied' }
      : { kind: 'notApplied' };
  }
  if (kind === 'IssueBodyUpdate') {
    if (value?.kind !== 'IssueBodyUpdate')
      throw new OperationNotApplicableError();
    return (await repository.getIssueOrPullRequestBody(url)) === value.body
      ? { kind: 'applied' }
      : { kind: 'notApplied' };
  }
  if (kind === 'IssueCommentBodyUpdate') {
    if (value?.kind !== 'IssueCommentBodyUpdate')
      throw new OperationNotApplicableError();
    const id = positiveCommentId(value.commentId);
    if (id === null) throw new OperationNotApplicableError();
    const comments = await repository.getIssueOrPullRequestComments(url);
    return comments.some(
      (comment) => comment.id === id && comment.body === value.body,
    )
      ? { kind: 'applied' }
      : { kind: 'notApplied' };
  }
  return { kind: 'notApplied' };
};

export const createGitHubConsoleIssueOperationKindApplier: ConsoleOperationKindApplierFactory =
  (context) => ({
    kinds,
    apply: async (projectCode, operation) => {
      try {
        return await applyOperation(context, projectCode, operation);
      } catch (error) {
        if (error instanceof OperationNotApplicableError)
          return rejected('operationNotApplicable');
        context.logError(error);
        return { kind: 'retryable', reason: 'githubRequestFailed' };
      }
    },
    readApplicationState: async (projectCode, operation) => {
      try {
        return await readState(context, projectCode, operation);
      } catch (error) {
        if (error instanceof OperationNotApplicableError)
          return { kind: 'unreadable' };
        context.logError(error);
        return { kind: 'unreadable' };
      }
    },
  });
