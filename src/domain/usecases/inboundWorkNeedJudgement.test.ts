import type { InboundTriageJudgement } from '../entities/inboundMessage/InboundMessage';

const { judgementWithWorkNeed } = jest.requireActual<{
  judgementWithWorkNeed: (
    judgement: InboundTriageJudgement,
    gateWorkNeeded: boolean | null,
  ) => InboundTriageJudgement;
}>('./inboundWorkNeedJudgement');
const ignoreCategory = 'ignore' as const;

describe('judgementWithWorkNeed', () => {
  const cases: Array<{
    name: string;
    judgement: InboundTriageJudgement;
    gateWorkNeeded: boolean | null;
    expected: InboundTriageJudgement;
  }> = [
    {
      name: 'leaves an action unchanged when work is needed',
      judgement: {
        messageId: 'action',
        category: 'action',
        destination: { kind: 'newTask' },
      },
      gateWorkNeeded: true,
      expected: {
        messageId: 'action',
        category: 'action',
        destination: { kind: 'newTask' },
      },
    },
    {
      name: 'leaves an action unchanged when the gate is false',
      judgement: {
        messageId: 'action-false',
        category: 'action',
        destination: { kind: 'newTask' },
      },
      gateWorkNeeded: false,
      expected: {
        messageId: 'action-false',
        category: 'action',
        destination: { kind: 'newTask' },
      },
    },
    {
      name: 'leaves an ignore unchanged when the gate is null',
      judgement: { messageId: 'ignore-null', category: 'ignore' },
      gateWorkNeeded: null,
      expected: { messageId: 'ignore-null', category: 'ignore' },
    },
    {
      name: 'leaves an ignore unchanged when the gate is false',
      judgement: { messageId: 'ignore-false', category: 'ignore' },
      gateWorkNeeded: false,
      expected: { messageId: 'ignore-false', category: 'ignore' },
    },
    {
      name: 'changes ignore without a destination to a new task action',
      judgement: { messageId: 'ignore-without', category: 'ignore' },
      gateWorkNeeded: true,
      expected: {
        messageId: 'ignore-without',
        category: 'action',
        destination: { kind: 'newTask' },
      },
    },
    {
      name: 'changes ignore with a new-task destination to a new task action',
      judgement: {
        messageId: 'ignore-new',
        category: 'ignore',
        connectedTaskUrl: 'unused',
      },
      gateWorkNeeded: true,
      expected: {
        messageId: 'ignore-new',
        category: 'action',
        destination: { kind: 'newTask' },
      },
    },
    {
      name: 'keeps an ignore existing-task destination',
      judgement: Object.assign(
        {
          messageId: 'ignore-existing',
          category: ignoreCategory,
        },
        {
          destination: {
            kind: 'existingTask',
            issueUrl: 'https://example.test/1',
          },
        },
      ),
      gateWorkNeeded: true,
      expected: {
        messageId: 'ignore-existing',
        category: 'action',
        destination: {
          kind: 'existingTask',
          issueUrl: 'https://example.test/1',
        },
      },
    },
    {
      name: 'keeps an ignore same-event destination',
      judgement: Object.assign(
        {
          messageId: 'ignore-same-event',
          category: ignoreCategory,
        },
        {
          destination: {
            kind: 'sameEventMessage',
            messageId: 'other-message',
          },
        },
      ),
      gateWorkNeeded: true,
      expected: {
        messageId: 'ignore-same-event',
        category: 'action',
        destination: {
          kind: 'sameEventMessage',
          messageId: 'other-message',
        },
      },
    },
    {
      name: 'changes record without a destination to a new task action',
      judgement: {
        messageId: 'record-without',
        category: 'record',
        destination: { kind: 'withoutDestination' },
      },
      gateWorkNeeded: true,
      expected: {
        messageId: 'record-without',
        category: 'action',
        destination: { kind: 'newTask' },
      },
    },
    {
      name: 'leaves record with an existing task unchanged',
      judgement: {
        messageId: 'record-existing',
        category: 'record',
        destination: {
          kind: 'existingTask',
          issueUrl: 'https://example.test/2',
        },
      },
      gateWorkNeeded: true,
      expected: {
        messageId: 'record-existing',
        category: 'record',
        destination: {
          kind: 'existingTask',
          issueUrl: 'https://example.test/2',
        },
      },
    },
    {
      name: 'leaves record without a destination unchanged when the gate is false',
      judgement: {
        messageId: 'record-false',
        category: 'record',
        destination: { kind: 'withoutDestination' },
      },
      gateWorkNeeded: false,
      expected: {
        messageId: 'record-false',
        category: 'record',
        destination: { kind: 'withoutDestination' },
      },
    },
  ];

  it.each(cases)('$name', ({ judgement, gateWorkNeeded, expected }) => {
    expect(judgementWithWorkNeed(judgement, gateWorkNeeded)).toEqual(expected);
  });
});
