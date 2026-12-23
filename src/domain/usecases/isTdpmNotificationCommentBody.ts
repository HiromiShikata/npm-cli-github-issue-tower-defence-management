import {
  AUTO_STATUS_CHECK_MESSAGE_HEAD,
  RATE_LIMIT_SESSION_END_MESSAGE,
} from './autoStatusCheckComments';
import { ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX } from './estimationFieldClearedCommentSuffix';
import {
  AGENT_COMMENT_WAKE_COMMENT_HEAD,
  BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
  DEPENDENCY_NOTIFICATION_COMMENT_HEADS,
} from './dependencyNotificationCommentHeads';

const LEGACY_DISPATCH_REPEATED_COMMENT_HEAD =
  'Next step agent dispatch repeated:';

const TDPM_NOTIFICATION_COMMENT_HEADS_EXCEPT_BULK_OWNER_OK_APPROVAL = [
  LEGACY_DISPATCH_REPEATED_COMMENT_HEAD,
  ...DEPENDENCY_NOTIFICATION_COMMENT_HEADS,
  RATE_LIMIT_SESSION_END_MESSAGE,
  AGENT_COMMENT_WAKE_COMMENT_HEAD,
];

const TDPM_NOTIFICATION_COMMENT_HEADS = [
  ...TDPM_NOTIFICATION_COMMENT_HEADS_EXCEPT_BULK_OWNER_OK_APPROVAL,
  BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
];

const isTdpmNotificationCommentBodyForHeads = (
  content: string,
  heads: string[],
): boolean =>
  content.endsWith(ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX) ||
  heads.some((head) => content.startsWith(head));

export const isTdpmNotificationCommentBody = (content: string): boolean =>
  isTdpmNotificationCommentBodyForHeads(
    content,
    TDPM_NOTIFICATION_COMMENT_HEADS,
  );

export const isTdpmNotificationCommentBodyExceptBulkOwnerOkApproval = (
  content: string,
): boolean =>
  isTdpmNotificationCommentBodyForHeads(
    content,
    TDPM_NOTIFICATION_COMMENT_HEADS_EXCEPT_BULK_OWNER_OK_APPROVAL,
  );

export const isAutoStatusCheckCommentBody = (content: string): boolean =>
  content.startsWith(AUTO_STATUS_CHECK_MESSAGE_HEAD);
