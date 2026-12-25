import type { ProjectItemAction } from '../../../domain/ProjectItemAction';
import type { ScreenData } from '../../../usecase/screenData';

export const buildProjectItemDetailSubmitNotice = (
  _screen: ScreenData,
  _projectItemId: string,
  action: ProjectItemAction,
): string => {
  if (action.type === 'Comment') {
    if (action.body === 'unnecessary') return 'Marked unnecessary';
    if (action.body === 'totally wrong') return 'Marked totally wrong';
    if (action.body === 'approved & merged') return 'Approved & Merged';
    return action.body;
  }
  if (
    action.type === 'CommentAndAwaitingWorkspace' ||
    action.type === 'CommentAndClose'
  )
    return action.body;
  if (action.type === 'ConfirmedAndClose') return 'confirmed → Closed';
  if (action.type === 'Snooze')
    return `Next Action ${action.preset.includes('h') ? 'Hour' : 'Date'} ${action.preset}`;
  if (action.type === 'OkAndAwaitingWorkspace')
    return 'Status → Awaiting Workspace';
  if (action.type === 'SetInTmuxByHuman') return 'Added to In Tmux by human';
  if (action.type === 'SetStatus') return `Status → ${action.statusName}`;
  if (action.type === 'SetStory')
    return `Story → ${_screen.stories.find((story) => story.storyOptionId === action.storyOptionId)?.name ?? ''}`;
  if (action.type === 'CloseNotPlanned') return 'Closed as not planned';
  if (action.type === 'Close') return 'Closed';
  if (action.type === 'DeleteAllComments') return 'Deleted all comments';
  if (action.type === 'SaveReactivationTrigger')
    return `Reactivation Trigger saved: ${action.dependedIssueUrls.length === 0 ? 'no depended issue' : action.dependedIssueUrls.join(', ')}${action.nextActionDate === null ? '' : `, ${action.nextActionDate.toISOString().slice(0, 10)}`}${action.nextActionHour === null ? ' (no hour)' : ` at ${action.nextActionHour}:00`}`;
  return '';
};
