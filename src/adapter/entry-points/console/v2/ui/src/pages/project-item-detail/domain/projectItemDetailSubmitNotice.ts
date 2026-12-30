import type { ScreenData } from '../../../usecase/screenData';
import type { ProjectItemDetailAction } from './projectItemDetailActionView';

export type ProjectItemDetailSubmitAction =
  | Exclude<ProjectItemDetailAction, { type: 'CreateTaskStatus' }>
  | (Extract<ProjectItemDetailAction, { type: 'CreateTaskStatus' }> & {
      createdIssueUrl?: string;
    })
  | { type: 'SetAgent'; agentOptionId: string }
  | {
      type: 'AddReviewComment';
      path: string;
      line: number;
      side: 'LEFT' | 'RIGHT';
      body: string;
    };

export const buildProjectItemDetailSubmitNotice = (
  screen: ScreenData,
  action: ProjectItemDetailSubmitAction,
  isManualTriage = false,
): string | null => {
  if (action.type === 'SetAgent') return `Agent → ${action.agentOptionId}`;
  if (action.type === 'CreateTaskStatus') return action.createdIssueUrl ?? null;
  if (action.type === 'AddReviewComment') return null;
  if (action.type === 'SubmitPullRequestReview') {
    if (action.action === 'approved & merged') return 'Approved & Merged';
    if (action.action === 'totally wrong') return 'Marked totally wrong';
    return 'Marked unnecessary';
  }
  if (action.type === 'Comment') {
    if (action.body === 'unnecessary') return 'Marked unnecessary';
    if (action.body === 'totally wrong') return 'Marked totally wrong';
    if (action.body === 'approved & merged') return 'Approved & Merged';
    return null;
  }
  if (action.type === 'CommentAndAwaitingWorkspace') return null;
  if (action.type === 'CommentAndClose') return null;
  if (action.type === 'ConfirmedAndClose') return 'confirmed → Closed';
  if (action.type === 'Snooze')
    return action.preset === '+1w' && isManualTriage
      ? 'Next Action Date +1w skip'
      : `Next Action ${action.preset.includes('h') ? 'Hour' : 'Date'} ${action.preset}`;
  if (action.type === 'OkAndAwaitingWorkspace')
    return 'ok → Awaiting Workspace';
  if (action.type === 'SetInTmuxByHuman') return 'Added to In Tmux by human';
  if (action.type === 'SetStatus') return `Status → ${action.statusName}`;
  if (action.type === 'SetStory')
    return `Story → ${screen.stories.find((story) => story.storyOptionId === action.storyOptionId)?.name ?? ''}`;
  if (action.type === 'CloseNotPlanned') return 'Closed as not planned';
  if (action.type === 'Close') return 'Closed';
  if (action.type === 'DeleteAllComments') return 'Deleted all comments';
  if (action.type === 'SaveReactivationTrigger') {
    const urlPart =
      action.dependedIssueUrls.length === 0
        ? 'no depended issue'
        : `depended issue ${action.dependedIssueUrls.join(', ')}`;
    const schedulePart =
      action.nextActionDate !== null && action.nextActionHour !== null
        ? `${action.nextActionDate.toISOString().slice(0, 10)} ${String(action.nextActionHour).padStart(2, '0')}:00 UTC`
        : action.nextActionDate !== null
          ? `${action.nextActionDate.toISOString().slice(0, 10)} (no hour)`
          : action.nextActionHour !== null
            ? `${String(action.nextActionHour).padStart(2, '0')}:00 UTC (no date)`
            : 'no next action date or hour';
    return `Reactivation Trigger saved: ${urlPart}, ${schedulePart}`;
  }
  return null;
};
