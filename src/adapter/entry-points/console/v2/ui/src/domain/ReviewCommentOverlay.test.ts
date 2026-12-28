import { describe, expect, it } from 'vitest';
import type { PendingOperation } from './PendingOperation';
import { overlayReviewCommentsForLine } from './ReviewCommentOverlay';

const operation = (
  operationId: string,
  kind: PendingOperation['kind'],
  state: PendingOperation['state'],
  value: { path: string; line: number; side: 'LEFT' | 'RIGHT'; body: string },
): PendingOperation => ({
  operationId,
  kind,
  projectItemId: 'item-1',
  value: kind === 'ReviewComment' ? value : { commentBody: value.body },
  state,
  attemptCount: 0,
  rejectionReason: state === 'Rejected' ? 'rejected' : null,
  createdAt: new Date(0),
});

describe('overlayReviewCommentsForLine', () => {
  it('keeps only matching queued and sending review comments', () => {
    const operations = [
      operation('queued', 'ReviewComment', 'Queued', {
        path: 'src/a.ts',
        line: 4,
        side: 'RIGHT',
        body: 'queued body',
      }),
      operation('sending', 'ReviewComment', 'Sending', {
        path: 'src/a.ts',
        line: 4,
        side: 'RIGHT',
        body: 'sending body',
      }),
      operation('rejected', 'ReviewComment', 'Rejected', {
        path: 'src/a.ts',
        line: 4,
        side: 'RIGHT',
        body: 'rejected body',
      }),
      operation('other-item', 'ReviewComment', 'Queued', {
        path: 'src/a.ts',
        line: 4,
        side: 'RIGHT',
        body: 'other item',
      }),
      operation('other-path', 'ReviewComment', 'Queued', {
        path: 'src/b.ts',
        line: 4,
        side: 'RIGHT',
        body: 'other path',
      }),
      operation('other-line', 'ReviewComment', 'Queued', {
        path: 'src/a.ts',
        line: 5,
        side: 'RIGHT',
        body: 'other line',
      }),
      operation('other-side', 'ReviewComment', 'Queued', {
        path: 'src/a.ts',
        line: 4,
        side: 'LEFT',
        body: 'other side',
      }),
      operation('comment', 'Comment', 'Queued', {
        path: 'src/a.ts',
        line: 4,
        side: 'RIGHT',
        body: 'ordinary comment',
      }),
      operation('status', 'Status', 'Sending', {
        path: 'src/a.ts',
        line: 4,
        side: 'RIGHT',
        body: 'status',
      }),
    ];
    operations[3] = { ...operations[3], projectItemId: 'item-2' };

    expect(
      overlayReviewCommentsForLine({
        operations,
        projectItemId: 'item-1',
        path: 'src/a.ts',
        line: 4,
        side: 'RIGHT',
      }),
    ).toEqual([
      { operationId: 'queued', body: 'queued body', state: 'Queued' },
      { operationId: 'sending', body: 'sending body', state: 'Sending' },
    ]);
  });
});
