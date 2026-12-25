import type {
  ConsoleOperation,
  ConsoleOperationKindName,
  ConsoleOperationOutcome,
} from '../domain/consoleOperation';
import type {
  ConsoleOperationApplicationState,
  ConsoleOperationKindApplier,
} from './adapter-interface/consoleOperationApplier';
import { consoleOperationDispatcher } from './consoleOperationDispatcher';

const createOperation = (
  kind: ConsoleOperationKindName,
  value: ConsoleOperation['value'] = undefined,
): ConsoleOperation => ({
  operationId: `operation-${kind}`,
  kind,
  projectItemId: null,
  value,
});

const createApplier = (input: {
  kinds: readonly ConsoleOperationKindName[];
  outcome?: ConsoleOperationOutcome;
  applicationState?: ConsoleOperationApplicationState;
}): {
  applier: ConsoleOperationKindApplier;
  applied: Array<{ projectCode: string; operation: ConsoleOperation }>;
  read: Array<{ projectCode: string; operation: ConsoleOperation }>;
} => {
  const applied: Array<{ projectCode: string; operation: ConsoleOperation }> =
    [];
  const read: Array<{ projectCode: string; operation: ConsoleOperation }> = [];
  return {
    applied,
    read,
    applier: {
      kinds: input.kinds,
      apply: async (projectCode, operation) => {
        applied.push({ projectCode, operation });
        return input.outcome ?? { kind: 'applied' };
      },
      readApplicationState: async (projectCode, operation) => {
        read.push({ projectCode, operation });
        return input.applicationState ?? { kind: 'unreadable' };
      },
    },
  };
};

describe('consoleOperationDispatcher', () => {
  it('supports only kinds listed by an applier', () => {
    const first = createApplier({ kinds: ['Status'] });
    const second = createApplier({ kinds: ['Story'] });
    const dispatcher = consoleOperationDispatcher([
      first.applier,
      second.applier,
    ]);

    const cases: Array<{
      kind: ConsoleOperationKindName;
      expected: boolean;
    }> = [
      { kind: 'Status', expected: true },
      { kind: 'Story', expected: true },
      { kind: 'Comment', expected: false },
    ];
    for (const testCase of cases) {
      expect(dispatcher.supports(testCase.kind)).toBe(testCase.expected);
    }
  });

  it('routes apply by the operation value kind', async () => {
    const status = createApplier({ kinds: ['Status'] });
    const story = createApplier({
      kinds: ['Story'],
      outcome: { kind: 'rejected', reason: 'projectItemNotFound' },
    });
    const dispatcher = consoleOperationDispatcher([
      status.applier,
      story.applier,
    ]);
    const operation = createOperation('Story', {
      kind: 'Story',
      storyOptionId: 'story-option',
    });

    await expect(dispatcher.apply('project-code', operation)).resolves.toEqual({
      kind: 'rejected',
      reason: 'projectItemNotFound',
    });
    expect(status.applied).toEqual([]);
    expect(story.applied).toEqual([{ projectCode: 'project-code', operation }]);
  });

  it('routes apply by the operation kind when the value is absent', async () => {
    const status = createApplier({ kinds: ['Status'] });
    const dispatcher = consoleOperationDispatcher([status.applier]);
    const operation = createOperation('Status');

    await expect(dispatcher.apply('project-code', operation)).resolves.toEqual({
      kind: 'applied',
    });
    expect(status.applied).toEqual([
      { projectCode: 'project-code', operation },
    ]);
  });

  it('routes application-state reads to the matching applier', async () => {
    const status = createApplier({
      kinds: ['Status'],
      applicationState: { kind: 'applied' },
    });
    const dispatcher = consoleOperationDispatcher([status.applier]);
    const operation = createOperation('Status');

    await expect(
      dispatcher.readApplicationState('project-code', operation),
    ).resolves.toEqual({ kind: 'applied' });
    expect(status.read).toEqual([{ projectCode: 'project-code', operation }]);
  });

  it.each([
    {
      method: 'apply' as const,
      expected: { kind: 'unsupportedKind', operationKind: 'Comment' },
    },
    {
      method: 'readApplicationState' as const,
      expected: { kind: 'unreadable' },
    },
  ])(
    'returns the contract result for an unsupported kind from $method',
    async ({ method, expected }) => {
      const dispatcher = consoleOperationDispatcher([]);
      const operation = createOperation('Comment');

      await expect(
        dispatcher[method]('project-code', operation),
      ).resolves.toEqual(expected);
    },
  );

  it('rejects duplicate kind registrations', () => {
    const first = createApplier({ kinds: ['Status'] });
    const second = createApplier({ kinds: ['Status'] });

    expect(() =>
      consoleOperationDispatcher([first.applier, second.applier]),
    ).toThrow();
  });
});
