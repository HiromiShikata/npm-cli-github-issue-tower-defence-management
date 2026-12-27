import {
  type ConsoleCloseAction,
  type ConsoleNextActionDateAction,
  type ConsoleReviewAction,
  isManualTriageTab,
} from './operations';
import type { ConsoleListItem, ConsoleTabName } from './types';

export type ConsoleToastColor =
  'green' | 'amber' | 'red' | 'gray' | 'blue' | 'error';

export type ConsoleActionKind =
  | { type: 'review'; action: ConsoleReviewAction }
  | { type: 'next_action_date'; action: ConsoleNextActionDateAction }
  | { type: 'set_story'; optionName: string }
  | { type: 'set_agent'; optionName: string }
  | { type: 'set_status'; optionName: string }
  | { type: 'set_in_tmux_by_human'; optionName: string }
  | { type: 'close'; action: ConsoleCloseAction }
  | { type: 'ok_and_awaiting_workspace' }
  | { type: 'confirmed_and_close' }
  | { type: 'delete_all_comments' }
  | { type: 'reactivation_trigger' }
  | { type: 'issue_rename' }
  | { type: 'set_depended_issue_url' }
  | { type: 'set_next_action_date' }
  | { type: 'set_next_action_hour' };

export const ACTION_TOAST_DELAY_MS = 5000;

export const itemRepositoryLabel = (
  nameWithOwner: string,
  itemNumber: number,
  isPr: boolean,
): string =>
  isPr ? `PR ${nameWithOwner}#${itemNumber}` : `${nameWithOwner}#${itemNumber}`;

export const itemToastLabel = (item: ConsoleListItem): string =>
  itemRepositoryLabel(item.nameWithOwner, item.number, item.isPr);

export const actionToastMessage = (
  kind: ConsoleActionKind,
  tab: ConsoleTabName,
): string => {
  switch (kind.type) {
    case 'review':
      if (kind.action === 'approve_and_merge') {
        return 'Approved & Merged';
      }
      if (kind.action === 'request_changes') {
        return 'Rejected';
      }
      if (kind.action === 'totally_wrong') {
        return 'Marked totally wrong';
      }
      return 'Marked unnecessary';
    case 'next_action_date':
      if (kind.action === 'snooze_1hour') {
        return 'Next Action Hour +1h';
      }
      if (kind.action === 'snooze_3hours') {
        return 'Next Action Hour +3h';
      }
      if (kind.action === 'snooze_6hours') {
        return 'Next Action Hour +6h';
      }
      if (kind.action === 'snooze_1day') {
        return 'Next Action Date +1d';
      }
      if (kind.action === 'snooze_2days') {
        return 'Next Action Date +2d';
      }
      if (kind.action === 'snooze_3days') {
        return 'Next Action Date +3d';
      }
      if (kind.action === 'snooze_5days') {
        return 'Next Action Date +5d';
      }
      if (kind.action === 'snooze_1month') {
        return 'Next Action Date +1mo';
      }
      return isManualTriageTab(tab)
        ? 'Next Action Date +1w skip'
        : 'Next Action Date +1w';
    case 'set_story':
      return `Story → ${kind.optionName}`;
    case 'set_agent':
      return `Agent → ${kind.optionName}`;
    case 'set_status':
      return `Status → ${kind.optionName}`;
    case 'set_in_tmux_by_human':
      return 'Added to In Tmux by human';
    case 'ok_and_awaiting_workspace':
      return 'ok → Awaiting Workspace';
    case 'confirmed_and_close':
      return 'confirmed → Closed';
    case 'close':
      return kind.action === 'close' ? 'Closed' : 'Closed as not planned';
    case 'delete_all_comments':
      return 'Deleted all comments';
    case 'reactivation_trigger':
      return 'Reactivation Trigger saved';
    case 'issue_rename':
      return 'Title renamed';
    case 'set_depended_issue_url':
      return 'Depended Issue URL saved';
    case 'set_next_action_date':
      return 'Next Action Date saved';
    case 'set_next_action_hour':
      return 'Next Action Hour saved';
  }
};

export const actionToastColor = (
  kind: ConsoleActionKind,
): ConsoleToastColor => {
  switch (kind.type) {
    case 'review':
      if (kind.action === 'approve_and_merge') {
        return 'green';
      }
      if (kind.action === 'request_changes') {
        return 'amber';
      }
      if (kind.action === 'totally_wrong') {
        return 'red';
      }
      return 'gray';
    case 'next_action_date':
      return 'amber';
    case 'set_story':
    case 'set_agent':
    case 'set_status':
    case 'set_in_tmux_by_human':
    case 'ok_and_awaiting_workspace':
      return 'blue';
    case 'confirmed_and_close':
    case 'close':
      return 'red';
    case 'delete_all_comments':
      return 'red';
    case 'reactivation_trigger':
      return 'blue';
    case 'issue_rename':
      return 'blue';
    case 'set_depended_issue_url':
    case 'set_next_action_date':
    case 'set_next_action_hour':
      return 'blue';
  }
};

export const actionAdvances = (
  kind: ConsoleActionKind,
  tab: ConsoleTabName,
): boolean => {
  if (kind.type === 'next_action_date') {
    return isManualTriageTab(tab);
  }
  if (
    kind.type === 'delete_all_comments' ||
    kind.type === 'reactivation_trigger' ||
    kind.type === 'issue_rename' ||
    kind.type === 'set_depended_issue_url' ||
    kind.type === 'set_next_action_date' ||
    kind.type === 'set_next_action_hour'
  ) {
    return false;
  }
  return true;
};

export const formatActionToast = (
  kind: ConsoleActionKind,
  item: ConsoleListItem,
  tab: ConsoleTabName,
): string => `${actionToastMessage(kind, tab)} — ${itemToastLabel(item)}`;
