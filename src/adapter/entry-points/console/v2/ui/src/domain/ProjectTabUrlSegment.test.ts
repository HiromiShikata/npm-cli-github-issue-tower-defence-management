import { describe, expect, it } from 'vitest';
import { PROJECT_TAB_NAMES } from './ProjectTab';
import {
  PROJECT_TAB_URL_SEGMENTS,
  parseProjectTabName,
} from './ProjectTabUrlSegment';

describe('ProjectTabUrlSegment', () => {
  it('maps every project tab to its URL segment and parses the exact inverse', () => {
    const cases = [
      ['TodoByHuman', 'todo-by-human'],
      ['AwaitingOwner', 'prs'],
      ['FailedPreparation', 'failed-preparation'],
      ['WorkflowBlocker', 'workflow-blocker'],
      ['Queued', 'queued'],
      ['Stories', 'stories'],
    ] as const;

    expect(PROJECT_TAB_NAMES).toEqual(cases.map(([tabName]) => tabName));
    for (const [tabName, segment] of cases) {
      expect(PROJECT_TAB_URL_SEGMENTS[tabName]).toBe(segment);
      expect(parseProjectTabName(segment)).toBe(tabName);
    }
  });

  it('returns null for segments outside the six exact tab names', () => {
    const invalidSegments = ['', 'todo_by_human', 'TodoByHuman', 'unknown'];

    for (const segment of invalidSegments) {
      expect(parseProjectTabName(segment)).toBeNull();
    }
  });
});
