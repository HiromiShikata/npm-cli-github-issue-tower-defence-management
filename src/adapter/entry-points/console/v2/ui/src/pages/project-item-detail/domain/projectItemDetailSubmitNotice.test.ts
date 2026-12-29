import { describe, expect, it } from 'vitest';
import type { ScreenData } from '../../../usecase/screenData';
import {
  buildProjectItemDetailSubmitNotice,
  type ProjectItemDetailSubmitAction,
} from './projectItemDetailSubmitNotice';

const screenNotReadByTheseActions = undefined as unknown as ScreenData;

describe('buildProjectItemDetailSubmitNotice', () => {
  it.each<{
    label: string;
    action: ProjectItemDetailSubmitAction;
    expected: string | null;
  }>([
    {
      label: 'line review comment shows no notice',
      action: {
        type: 'AddReviewComment',
        path: 'src/a.ts',
        line: 1,
        side: 'RIGHT',
        body: 'explain this addition',
      },
      expected: null,
    },
    {
      label: 'agent change shows the agent name',
      action: { type: 'SetAgent', agentOptionId: 'developer' },
      expected: 'Agent → developer',
    },
  ])('$label', ({ action, expected }) => {
    expect(
      buildProjectItemDetailSubmitNotice(screenNotReadByTheseActions, action),
    ).toBe(expected);
  });
});
