import type { PendingOperationValue } from '../../domain/PendingOperation';
import type { Project } from '../../domain/Project';
import type { ProjectItem } from '../../domain/ProjectItem';
import type { Story } from '../../domain/Story';
export type ServerProjectItemChange =
  | { kind: 'upsert'; projectItem: ProjectItem }
  | { kind: 'delete'; projectItemId: string };
export type ServerStoryChange =
  | { kind: 'upsertStory'; story: Story }
  | { kind: 'deleteStory'; storyOptionId: string };
export type ServerProjectChange = { kind: 'upsertProject'; project: Project };
export type ServerChange =
  ServerProjectItemChange | ServerStoryChange | ServerProjectChange;
export type ServerChangeEntry = {
  revision: number;
  change: ServerChange;
};
export type ServerChangesReadResult =
  | { kind: 'upToDate'; latestRevision: number }
  | { kind: 'changes'; latestRevision: number; entries: ServerChangeEntry[] }
  | {
      kind: 'fullResyncRequired';
      latestRevision: number;
      reason: 'cursorOlderThanRetainedRange' | 'cursorAheadOfLatestRevision';
    }
  | { kind: 'invalidCursorRevision' }
  | { kind: 'unknownProject' };
export type ServerFullSnapshotResult =
  | {
      kind: 'snapshot';
      latestRevision: number;
      project: Project;
      stories: Story[];
      projectItems: ProjectItem[];
      defaultNameWithOwner?: string | null;
    }
  | { kind: 'unknownProject' };
export class ServerGatewayContractError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ServerGatewayContractError';
  }
}

export class ServerOperationUnsupportedKindError extends ServerGatewayContractError {
  public constructor() {
    super('Server does not apply this operation kind');
    this.name = 'ServerOperationUnsupportedKindError';
  }
}

export type ServerOperationSubmitResult =
  | { kind: 'applied'; createdIssueUrl?: string }
  | { kind: 'rejected'; reason: string }
  | { kind: 'notReached' };
export type ServerOperationSubmitInput = {
  operationId: string;
  projectItemId: string | null;
  value: PendingOperationValue;
};
export type ServerGateway = {
  readChangesAfter: (
    pjcode: string,
    cursorRevision: number,
  ) => Promise<ServerChangesReadResult>;
  readFullSnapshot: (pjcode: string) => Promise<ServerFullSnapshotResult>;
  submitOperation: (
    pjcode: string,
    operation: ServerOperationSubmitInput,
  ) => Promise<ServerOperationSubmitResult>;
};
