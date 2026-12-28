import type { StatusTransitionRecord } from '../../entities/StatusTransition';

export type FetchedIssueStatusTransitions = {
  transitions: StatusTransitionRecord[];
  remainingGraphqlRequestCount: number;
};

export interface IssueStatusTransitionRepository {
  fetchStatusTransitionsOfIssue: (
    issueUrl: string,
    projectId: string,
  ) => Promise<FetchedIssueStatusTransitions>;
}
