import { describe, expect, it } from 'vitest';
import type { ProjectItem } from '../../../../domain/ProjectItem';
import { createActionDraft } from './useProjectItemDetailScreen';

describe('createActionDraft', () => {
  it('keeps the item title of a created task in the draft value', () => {
    const draft = createActionDraft(
      {
        type: 'CreateTaskStatus',
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
        commentBody: 'First line\nSecond line',
        itemUrl: 'https://github.com/example/repository/issues/7',
        itemTitle: 'Item title',
      },
      {} as ProjectItem,
      'item-1',
      'operation-1',
    );

    expect(draft).toEqual({
      operationId: 'operation-1',
      projectItemId: 'item-1',
      kind: 'CreateTaskStatus',
      value: {
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
        commentBody: 'First line\nSecond line',
        itemUrl: 'https://github.com/example/repository/issues/7',
        itemTitle: 'Item title',
      },
    });
  });
});
