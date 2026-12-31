import { describe, expect, it } from 'vitest';
import type { PendingOperation } from './PendingOperation';
import { transitionPendingOperation } from './PendingOperationTransition';

const base: PendingOperation = {
  operationId: 'operation-1',
  kind: 'Status',
  projectItemId: 'item-1',
  value: { statusName: 'Preparation', commentBody: null },
  state: 'Queued',
  attemptCount: 2,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
};

describe('PendingOperationTransition', () => {
  it('handles every allowed transition and refuses every other pair', () => {
    const cases: Array<{
      state: PendingOperation['state'];
      event: Parameters<typeof transitionPendingOperation>[1];
      expected: ReturnType<typeof transitionPendingOperation>;
    }> = [
      {
        state: 'Queued',
        event: { type: 'Send' },
        expected: {
          outcome: 'Transitioned',
          operation: { ...base, state: 'Sending', attemptCount: 3 },
        },
      },
      {
        state: 'Sending',
        event: { type: 'ServerApplied' },
        expected: { outcome: 'Removed', operationId: 'operation-1' },
      },
      {
        state: 'Sending',
        event: { type: 'ServerUnreached' },
        expected: {
          outcome: 'Transitioned',
          operation: { ...base, state: 'Queued' },
        },
      },
      {
        state: 'Sending',
        event: { type: 'ServerRejected', reason: 'invalid status' },
        expected: {
          outcome: 'Transitioned',
          operation: {
            ...base,
            state: 'Rejected',
            rejectionReason: 'invalid status',
          },
        },
      },
      {
        state: 'Rejected',
        event: { type: 'Resend' },
        expected: {
          outcome: 'Transitioned',
          operation: { ...base, state: 'Queued' },
        },
      },
      {
        state: 'Rejected',
        event: { type: 'Cancel' },
        expected: { outcome: 'Removed', operationId: 'operation-1' },
      },
      {
        state: 'Queued',
        event: { type: 'ServerApplied' },
        expected: {
          outcome: 'Refused',
          from: 'Queued',
          event: 'ServerApplied',
        },
      },
      {
        state: 'Queued',
        event: { type: 'ServerUnreached' },
        expected: {
          outcome: 'Refused',
          from: 'Queued',
          event: 'ServerUnreached',
        },
      },
      {
        state: 'Queued',
        event: { type: 'ServerRejected', reason: 'no' },
        expected: {
          outcome: 'Refused',
          from: 'Queued',
          event: 'ServerRejected',
        },
      },
      {
        state: 'Queued',
        event: { type: 'Resend' },
        expected: { outcome: 'Refused', from: 'Queued', event: 'Resend' },
      },
      {
        state: 'Queued',
        event: { type: 'Cancel' },
        expected: { outcome: 'Refused', from: 'Queued', event: 'Cancel' },
      },
      {
        state: 'Sending',
        event: { type: 'Send' },
        expected: { outcome: 'Refused', from: 'Sending', event: 'Send' },
      },
      {
        state: 'Sending',
        event: { type: 'Resend' },
        expected: { outcome: 'Refused', from: 'Sending', event: 'Resend' },
      },
      {
        state: 'Sending',
        event: { type: 'Cancel' },
        expected: { outcome: 'Refused', from: 'Sending', event: 'Cancel' },
      },
      {
        state: 'Rejected',
        event: { type: 'Send' },
        expected: { outcome: 'Refused', from: 'Rejected', event: 'Send' },
      },
      {
        state: 'Rejected',
        event: { type: 'ServerApplied' },
        expected: {
          outcome: 'Refused',
          from: 'Rejected',
          event: 'ServerApplied',
        },
      },
      {
        state: 'Rejected',
        event: { type: 'ServerUnreached' },
        expected: {
          outcome: 'Refused',
          from: 'Rejected',
          event: 'ServerUnreached',
        },
      },
      {
        state: 'Rejected',
        event: { type: 'ServerRejected', reason: 'no' },
        expected: {
          outcome: 'Refused',
          from: 'Rejected',
          event: 'ServerRejected',
        },
      },
    ];
    for (const testCase of cases) {
      const operation = { ...base, state: testCase.state };
      expect(transitionPendingOperation(operation, testCase.event)).toEqual(
        testCase.expected,
      );
    }
  });

  it('never mutates the operation while transitioning', () => {
    const operation = { ...base };
    const before = { ...operation };
    transitionPendingOperation(operation, { type: 'Send' });
    expect(operation).toEqual(before);
  });

  it('records rejection time and clears rejection details when resent', () => {
    const rejectedAt = new Date('2026-12-24T01:02:03.456Z');
    const cases = [
      {
        operation: { ...base, state: 'Sending' as const, rejectedAt: null },
        event: {
          type: 'ServerRejected' as const,
          reason: 'invalid status',
          at: rejectedAt,
        },
        expected: {
          outcome: 'Transitioned' as const,
          operation: {
            ...base,
            state: 'Rejected' as const,
            rejectionReason: 'invalid status',
            rejectedAt,
          },
        },
      },
      {
        operation: {
          ...base,
          state: 'Rejected' as const,
          rejectionReason: 'old reason',
          rejectedAt,
        },
        event: { type: 'Resend' as const },
        expected: {
          outcome: 'Transitioned' as const,
          operation: {
            ...base,
            state: 'Queued' as const,
            rejectionReason: null,
            rejectedAt: null,
          },
        },
      },
    ];
    for (const testCase of cases) {
      expect(
        transitionPendingOperation(
          testCase.operation as Parameters<
            typeof transitionPendingOperation
          >[0],
          testCase.event as Parameters<typeof transitionPendingOperation>[1],
        ),
      ).toEqual(testCase.expected);
    }
  });
});
