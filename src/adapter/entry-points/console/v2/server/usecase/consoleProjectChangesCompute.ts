import type { ConsoleProjectChange } from '../domain/consoleProjectChange';
import type {
  ConsoleProject,
  ConsoleProjectAgentOption,
  ConsoleProjectStatusOption,
} from '../domain/consoleProject';

const stringArraysEqual = (
  left: string[] | undefined,
  right: string[] | undefined,
): boolean =>
  left === undefined
    ? right === undefined
    : right !== undefined &&
      left.length === right.length &&
      left.every((value, index) => value === right[index]);

const statusOptionsEqual = (
  left: ConsoleProjectStatusOption[] | undefined,
  right: ConsoleProjectStatusOption[] | undefined,
): boolean =>
  left === undefined
    ? right === undefined
    : right !== undefined &&
      left.length === right.length &&
      left.every(
        (value, index) =>
          value.name === right[index].name &&
          value.color === right[index].color,
      );

const agentOptionsEqual = (
  left: ConsoleProjectAgentOption[] | undefined,
  right: ConsoleProjectAgentOption[] | undefined,
): boolean =>
  left === undefined
    ? right === undefined
    : right !== undefined &&
      left.length === right.length &&
      left.every(
        (value, index) =>
          value.agentOptionId === right[index].agentOptionId &&
          value.name === right[index].name &&
          value.color === right[index].color,
      );

const consoleProjectEquals = (
  left: ConsoleProject,
  right: ConsoleProject,
): boolean =>
  left.pjcode === right.pjcode &&
  left.name === right.name &&
  left.githubProjectUrl === right.githubProjectUrl &&
  left.assigneeLogin === right.assigneeLogin &&
  stringArraysEqual(left.visibleAssigneeLogins, right.visibleAssigneeLogins) &&
  left.workflowBlockerStoryName === right.workflowBlockerStoryName &&
  statusOptionsEqual(left.statusOptions, right.statusOptions) &&
  agentOptionsEqual(left.agentOptions, right.agentOptions) &&
  left.nameWithOwner === right.nameWithOwner &&
  left.maximumPreparingIssuesCount === right.maximumPreparingIssuesCount;

export const consoleProjectChangesCompute = (
  recordedProject: ConsoleProject | null,
  currentProject: ConsoleProject,
): ConsoleProjectChange[] =>
  recordedProject === null ||
  !consoleProjectEquals(recordedProject, currentProject)
    ? [{ kind: 'upsertProject', project: currentProject }]
    : [];
