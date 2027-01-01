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
  issueWritesEnabled?: boolean;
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
};
