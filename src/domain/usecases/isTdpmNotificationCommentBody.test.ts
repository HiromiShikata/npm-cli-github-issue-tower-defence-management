import { RATE_LIMIT_SESSION_END_MESSAGE } from './autoStatusCheckComments';
import { ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX } from './CreateEstimationIssueUseCase';
import {
  ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD,
  ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD,
  AGENT_COMMENT_WAKE_COMMENT_HEAD,
  BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
  CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD,
  DEPENDED_ISSUE_URL_RESTORED_COMMENT_HEAD,
  DEPENDED_ISSUE_URLS_COMMENT_HEAD,
  DEPENDENCY_REMOVED_COMMENT_HEAD,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
  SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD,
  SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';
import { isTdpmNotificationCommentBody } from './isTdpmNotificationCommentBody';

describe('isTdpmNotificationCommentBody', () => {
  it.each([
    ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD,
    ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD,
    AGENT_COMMENT_WAKE_COMMENT_HEAD,
    BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
    CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD,
    DEPENDED_ISSUE_URL_RESTORED_COMMENT_HEAD,
    DEPENDED_ISSUE_URLS_COMMENT_HEAD,
    DEPENDENCY_REMOVED_COMMENT_HEAD,
    REACTIVATION_TRIGGER_COMMENT_HEAD,
    SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD,
    SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD,
  ])('recognizes a notification body beginning with %s', (head) => {
    expect(
      isTdpmNotificationCommentBody(`${head}\n- notification details`),
    ).toBe(true);
  });

  it.each([
    {
      name: 'estimation field cleared suffix',
      body: `Estimation field${ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX}`,
    },
    {
      name: 'rate limit session end message',
      body: RATE_LIMIT_SESSION_END_MESSAGE,
    },
  ])('recognizes the $name notification body', ({ body }) => {
    expect(isTdpmNotificationCommentBody(body)).toBe(true);
  });

  it.each([
    'Owner approval is recorded.',
    `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD.slice(0, -1)} ordinary text`,
  ])('does not recognize an unrelated body: %s', (body) => {
    expect(isTdpmNotificationCommentBody(body)).toBe(false);
  });
});
