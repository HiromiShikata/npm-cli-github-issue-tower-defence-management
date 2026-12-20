import { isOwnerAnswerComment } from './isOwnerAnswerComment';
import { isHumanComment } from './isHumanComment';
import { BULK_OWNER_OK_APPROVAL_COMMENT_HEAD } from './dependencyNotificationCommentHeads';
import { RATE_LIMIT_SESSION_END_MESSAGE } from './autoStatusCheckComments';

const trustedAuthor = 'HiromiShikata';
const untrustedAuthor = 'outside-contributor';
const isTrustedAuthor = (author: string): boolean => author === trustedAuthor;

describe('isOwnerAnswerComment', () => {
  const cases: {
    name: string;
    comment: { author: string; content: string };
    expected: boolean;
  }[] = [
    {
      name: 'accepts a human reply from the trusted author',
      comment: {
        author: trustedAuthor,
        content: 'Please investigate the alternative approach instead.',
      },
      expected: true,
    },
    {
      name: 'accepts a comment from an untrusted author as human input',
      comment: {
        author: untrustedAuthor,
        content: 'A drive-by remark.',
      },
      expected: true,
    },
    {
      name: 'accepts the bulk approval record from the trusted author',
      comment: {
        author: trustedAuthor,
        content: `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD}\n- Approved: 3`,
      },
      expected: true,
    },
    {
      name: 'follows isHumanComment for a bulk approval record from an untrusted author',
      comment: {
        author: untrustedAuthor,
        content: `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD}\n- Approved: 3`,
      },
      expected: true,
    },
    {
      name: 'rejects an agent report',
      comment: {
        author: trustedAuthor,
        content:
          'From: :robot: developer (example-model)\n\n```json\n{}\n```',
      },
      expected: false,
    },
    {
      name: 'rejects a dependency notification',
      comment: {
        author: trustedAuthor,
        content: 'Dependency removed: https://github.com/example/repo/issues/1',
      },
      expected: false,
    },
    {
      name: 'rejects a rate-limit session end message',
      comment: {
        author: trustedAuthor,
        content: RATE_LIMIT_SESSION_END_MESSAGE,
      },
      expected: false,
    },
  ];

  it.each(cases)('$name', ({ comment, expected }) => {
    expect(isOwnerAnswerComment(comment, isTrustedAuthor)).toBe(expected);
  });

  it('keeps the bulk approval record out of isHumanComment', () => {
    const comment = {
      author: trustedAuthor,
      content: `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD}\n- Approved: 3`,
    };

    expect(isHumanComment(comment, isTrustedAuthor)).toBe(false);
  });
});
