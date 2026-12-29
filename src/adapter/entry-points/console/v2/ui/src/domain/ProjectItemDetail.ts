import type {
  CrossReference,
  ProjectItemState,
  ProjectItemStateReason,
} from './CrossReference';
import type {
  PullRequestContent,
  RelatedPullRequest,
} from './PullRequestContent';

export type ProjectItemDetail = {
  projectItemId: string;
  body: string;
  updatedAt: Date;
  url?: string;
  title?: string;
  labels?: string[];
  state?: ProjectItemState;
  stateReason?: ProjectItemStateReason | null;
  crossReferences?: CrossReference[];
  pullRequest?: PullRequestContent | null;
  relatedPullRequests?: RelatedPullRequest[];
  /** True only when the server applies issue operations (edit title, toggle checkboxes). */
  issueOperationsEnabled?: boolean;
};
