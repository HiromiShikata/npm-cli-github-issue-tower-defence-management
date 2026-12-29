import type {
  ConsoleChangeLog,
  ConsoleLogChange,
} from '../../domain/consoleChangeLog';
import {
  consoleOperationKindTargetsProject,
  consoleOperationKinds,
  consoleOperationRejectionReasons,
  consoleOperationValueParse,
  type ConsoleOperationLedger,
} from '../../domain/consoleOperation';
import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ConsoleProject } from '../../domain/consoleProject';
import type { ConsoleStory } from '../../domain/consoleStory';

export class ConsoleV2StoredRecordError extends Error {
  readonly filePath: string;

  constructor(filePath: string) {
    super(`Invalid stored console V2 record: ${filePath}`);
    this.name = 'ConsoleV2StoredRecordError';
    this.filePath = filePath;
  }
}

export const parseStoredRecordJson = (
  filePath: string,
  text: string,
): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new ConsoleV2StoredRecordError(filePath);
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isProjectItem = (value: unknown): value is ConsoleProjectItem => {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.projectItemId) &&
    (value.kind === 'Issue' || value.kind === 'PullRequest') &&
    typeof value.number === 'number' &&
    Number.isInteger(value.number) &&
    typeof value.title === 'string' &&
    typeof value.status === 'string' &&
    (typeof value.storyOptionId === 'string' || value.storyOptionId === null) &&
    (typeof value.agent === 'string' || value.agent === null) &&
    (typeof value.nextActionDate === 'string' ||
      value.nextActionDate === null) &&
    (typeof value.nextActionHour === 'number' ||
      value.nextActionHour === null) &&
    (value.nextActionHour === null || Number.isInteger(value.nextActionHour)) &&
    typeof value.updatedAt === 'string' &&
    typeof value.isClosed === 'boolean' &&
    Array.isArray(value.assigneeLogins) &&
    value.assigneeLogins.every((login) => typeof login === 'string') &&
    Array.isArray(value.dependedIssueUrls) &&
    value.dependedIssueUrls.every((url) => typeof url === 'string') &&
    (typeof value.statusLabelTargetStatus === 'string' ||
      value.statusLabelTargetStatus === null) &&
    typeof value.hasStatusLabelMismatch === 'boolean'
  );
};

const isStory = (value: unknown): value is ConsoleStory =>
  isRecord(value) &&
  isNonEmptyString(value.storyOptionId) &&
  typeof value.name === 'string' &&
  typeof value.color === 'string' &&
  typeof value.description === 'string' &&
  typeof value.order === 'number' &&
  Number.isInteger(value.order);

export const isConsoleProject = (value: unknown): value is ConsoleProject => {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.pjcode) &&
    typeof value.name === 'string' &&
    typeof value.githubProjectUrl === 'string' &&
    (value.assigneeLogin === undefined ||
      typeof value.assigneeLogin === 'string') &&
    (value.visibleAssigneeLogins === undefined ||
      (Array.isArray(value.visibleAssigneeLogins) &&
        value.visibleAssigneeLogins.every(
          (login) => typeof login === 'string',
        ))) &&
    (value.workflowBlockerStoryName === undefined ||
      value.workflowBlockerStoryName === null ||
      typeof value.workflowBlockerStoryName === 'string') &&
    (value.statusOptions === undefined ||
      (Array.isArray(value.statusOptions) &&
        value.statusOptions.every(
          (option) =>
            isRecord(option) &&
            typeof option.name === 'string' &&
            typeof option.color === 'string',
        ))) &&
    (value.agentOptions === undefined ||
      (Array.isArray(value.agentOptions) &&
        value.agentOptions.every(
          (option) =>
            isRecord(option) &&
            isNonEmptyString(option.agentOptionId) &&
            typeof option.name === 'string' &&
            typeof option.color === 'string',
        ))) &&
    (value.nameWithOwner === undefined ||
      typeof value.nameWithOwner === 'string') &&
    (value.maximumPreparingIssuesCount === undefined ||
      value.maximumPreparingIssuesCount === null ||
      (typeof value.maximumPreparingIssuesCount === 'number' &&
        Number.isInteger(value.maximumPreparingIssuesCount)))
  );
};

const isConsoleChange = (value: unknown): boolean => {
  if (!isRecord(value) || typeof value.kind !== 'string') return false;
  if (value.kind === 'delete') return isNonEmptyString(value.projectItemId);
  if (value.kind === 'upsert') return isProjectItem(value.projectItem);
  if (value.kind === 'upsertProject') return isConsoleProject(value.project);
  if (value.kind === 'upsertStory') return isStory(value.story);
  return value.kind === 'deleteStory' && isNonEmptyString(value.storyOptionId);
};

export const isConsoleChangeLog = (
  value: unknown,
): value is ConsoleChangeLog<ConsoleLogChange> => {
  if (!isRecord(value)) return false;
  if (
    !isNonEmptyString(value.projectCode) ||
    typeof value.retainedEntryLimit !== 'number' ||
    !Number.isInteger(value.retainedEntryLimit) ||
    value.retainedEntryLimit < 1 ||
    typeof value.latestRevision !== 'number' ||
    !Number.isInteger(value.latestRevision) ||
    value.latestRevision < 0 ||
    !Array.isArray(value.entries)
  )
    return false;
  return value.entries.every((entry) => {
    if (!isRecord(entry)) return false;
    return (
      typeof entry.revision === 'number' &&
      Number.isInteger(entry.revision) &&
      entry.revision >= 1 &&
      isConsoleChange(entry.change)
    );
  });
};

export const isConsoleOperationLedger = (
  value: unknown,
): value is ConsoleOperationLedger => {
  if (!isRecord(value) || !Array.isArray(value.entries)) return false;
  return value.entries.every((entry) => {
    if (
      !isRecord(entry) ||
      !isRecord(entry.operation) ||
      !isRecord(entry.outcome)
    )
      return false;
    const operation = entry.operation;
    const outcome = entry.outcome;
    const operationKind = consoleOperationKinds.find(
      (kind) => kind === operation.kind,
    );
    if (!operationKind) return false;
    const parsedValue = consoleOperationValueParse(operation.value);
    return (
      isNonEmptyString(operation.operationId) &&
      (isNonEmptyString(operation.projectItemId) ||
        (operation.projectItemId === null &&
          consoleOperationKindTargetsProject(operationKind))) &&
      parsedValue.kind === 'parsed' &&
      parsedValue.value.kind === operationKind &&
      (outcome.kind === 'applying' ||
        outcome.kind === 'applied' ||
        (outcome.kind === 'rejected' &&
          consoleOperationRejectionReasons.some(
            (reason) => reason === outcome.reason,
          )))
    );
  });
};

export const isConsoleProjectItemList = (
  value: unknown,
): value is ConsoleProjectItem[] =>
  Array.isArray(value) && value.every(isProjectItem);

export const isConsoleStoryList = (value: unknown): value is ConsoleStory[] =>
  Array.isArray(value) && value.every(isStory);
