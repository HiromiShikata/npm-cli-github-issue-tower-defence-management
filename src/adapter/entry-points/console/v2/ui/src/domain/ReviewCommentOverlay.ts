import type { ProjectOrItemPendingOperation } from './PendingOperation';

export type PendingReviewComment = {
  operationId: string;
  path?: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
  body: string;
};

export const pendingReviewCommentsForProjectItem = (
  operations: ProjectOrItemPendingOperation[],
  projectItemId: string,
): PendingReviewComment[] =>
  operations.flatMap((operation) => {
    if (
      operation.kind !== 'ReviewComment' ||
      operation.projectItemId !== projectItemId ||
      (operation.state !== 'Queued' && operation.state !== 'Sending')
    )
      return [];
    const value = operation.value as {
      path: string;
      line: number;
      side: 'LEFT' | 'RIGHT';
      body: string;
    };
    return [{ operationId: operation.operationId, ...value }];
  });

export const overlayReviewCommentsForLine = ({
  operations,
  projectItemId,
  path,
  line,
  side,
}: {
  operations: ProjectOrItemPendingOperation[];
  projectItemId: string;
  path: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
}) =>
  operations
    .filter(
      (operation) =>
        operation.kind === 'ReviewComment' &&
        operation.projectItemId === projectItemId &&
        (operation.state === 'Queued' || operation.state === 'Sending') &&
        (
          operation.value as {
            path: string;
            line: number;
            side: 'LEFT' | 'RIGHT';
          }
        ).path === path &&
        (
          operation.value as {
            path: string;
            line: number;
            side: 'LEFT' | 'RIGHT';
          }
        ).line === line &&
        (
          operation.value as {
            path: string;
            line: number;
            side: 'LEFT' | 'RIGHT';
          }
        ).side === side,
    )
    .map((operation) => {
      const value = operation.value as {
        path: string;
        line: number;
        side: 'LEFT' | 'RIGHT';
        body: string;
      };
      return {
        operationId: operation.operationId,
        body: value.body,
        state: operation.state,
      };
    });
