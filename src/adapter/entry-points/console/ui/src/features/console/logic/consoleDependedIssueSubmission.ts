import { SET_DEPENDED_ISSUE_URL_OPERATION_PATH } from '../lib/consoleApi';
import type { ConsoleActionKind } from './actionToast';

export const isDependedIssueSubmissionAction = (
  kind: ConsoleActionKind,
  firstOfflineApiPath: string | undefined,
): boolean =>
  kind.type !== 'reactivation_trigger' &&
  firstOfflineApiPath === SET_DEPENDED_ISSUE_URL_OPERATION_PATH;
