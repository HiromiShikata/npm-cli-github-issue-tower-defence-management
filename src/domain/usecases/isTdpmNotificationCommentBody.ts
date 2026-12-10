import {
  AUTO_STATUS_CHECK_MESSAGE_HEAD,
  RATE_LIMIT_SESSION_END_MESSAGE,
} from './autoStatusCheckComments';
import { ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX } from './estimationFieldClearedCommentSuffix';
import {
  BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
  DEPENDENCY_NOTIFICATION_COMMENT_HEADS,
} from './dependencyNotificationCommentHeads';

const LEGACY_DISPATCH_REPEATED_COMMENT_HEAD =
  'Next step agent dispatch repeated:';

const TDPM_NOTIFICATION_COMMENT_HEADS = [
  LEGACY_DISPATCH_REPEATED_COMMENT_HEAD,
  ...DEPENDENCY_NOTIFICATION_COMMENT_HEADS,
  BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
  RATE_LIMIT_SESSION_END_MESSAGE,
];

export const isTdpmNotificationCommentBody = (content: string): boolean =>
  content.endsWith(ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX) ||
  TDPM_NOTIFICATION_COMMENT_HEADS.some((head) => content.startsWith(head));

export const isAutoStatusCheckCommentBody = (content: string): boolean =>
  content.startsWith(AUTO_STATUS_CHECK_MESSAGE_HEAD);
