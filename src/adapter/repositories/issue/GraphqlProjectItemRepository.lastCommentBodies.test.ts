import { lastCommentBodiesOf } from './GraphqlProjectItemRepository';

describe('lastCommentBodiesOf', () => {
  it.each([
    {
      name: 'an item without a comments connection',
      comments: undefined,
      expected: [],
    },
    {
      name: 'an item with no comments',
      comments: { nodes: [] },
      expected: [],
    },
    {
      name: 'an item whose recent comments are returned oldest first',
      comments: {
        nodes: [{ body: 'older' }, { body: 'newer' }],
      },
      expected: ['older', 'newer'],
    },
  ])('maps bodies for $name', ({ comments, expected }) => {
    expect(lastCommentBodiesOf(comments)).toEqual(expected);
  });
});
