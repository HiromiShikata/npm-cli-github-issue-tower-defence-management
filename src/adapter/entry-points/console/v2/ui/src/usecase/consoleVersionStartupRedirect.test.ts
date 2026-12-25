import { describe, expect, it } from 'vitest';
import type { ProjectTabName } from '../domain/ProjectTab';
import { decideConsoleVersionStartupRedirect } from './consoleVersionStartupRedirect';

describe('decideConsoleVersionStartupRedirect', () => {
  it('redirects stored v1 preferences and absent values to the matching V1 tab', () => {
    const tabs: ProjectTabName[] = [
      'TodoByHuman',
      'AwaitingOwner',
      'FailedPreparation',
      'WorkflowBlocker',
      'Queued',
      'Stories',
    ];

    for (const tabName of tabs) {
      for (const storedValue of [null, 'v1']) {
        expect(
          decideConsoleVersionStartupRedirect({
            storedValue,
            pjcode: 'acme',
            tabName,
          }),
        ).toBe(
          `/projects/acme/${
            {
              TodoByHuman: 'todo-by-human',
              AwaitingOwner: 'prs',
              FailedPreparation: 'failed-preparation',
              WorkflowBlocker: 'workflow-blocker',
              Queued: 'queued',
              Stories: 'stories',
            }[tabName]
          }`,
        );
      }
      expect(
        decideConsoleVersionStartupRedirect({
          storedValue: 'v2',
          pjcode: 'acme',
          tabName,
        }),
      ).toBeNull();
    }
  });
});
