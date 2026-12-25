import type { Project } from '../../../domain/Project';
import type { ProjectItem } from '../../../domain/ProjectItem';
import type { ProjectItemAction } from '../../../domain/ProjectItemAction';

export type ProjectItemDetailActionView = {
  label: string;
  action: ProjectItemAction;
};

export const buildProjectItemDetailActionViews = (
  item: ProjectItem,
  project: Project,
): ProjectItemDetailActionView[] => {
  const actions: ProjectItemDetailActionView[] = [
    { label: '+1h', action: { type: 'Snooze', preset: '+1h' } },
    { label: '+3h', action: { type: 'Snooze', preset: '+3h' } },
    { label: '+6h', action: { type: 'Snooze', preset: '+6h' } },
    { label: '+1d', action: { type: 'Snooze', preset: '+1d' } },
    { label: '+2d', action: { type: 'Snooze', preset: '+2d' } },
    { label: '+3d', action: { type: 'Snooze', preset: '+3d' } },
    { label: '+5d', action: { type: 'Snooze', preset: '+5d' } },
    { label: '+1w', action: { type: 'Snooze', preset: '+1w' } },
    { label: '+1mo', action: { type: 'Snooze', preset: '+1mo' } },
    {
      label: 'Awaiting Workspace',
      action: { type: 'SetStatus', statusName: 'Awaiting Workspace' },
    },
    { label: 'In Tmux by human', action: { type: 'SetInTmuxByHuman' } },
    {
      label: 'Todo by human',
      action: { type: 'SetStatus', statusName: 'Todo by human' },
    },
  ];
  if (item.kind === 'PullRequest') {
    actions.push(
      {
        label: 'Unnecessary',
        action: { type: 'Comment', body: 'unnecessary' },
      },
      {
        label: 'Totally wrong',
        action: { type: 'Comment', body: 'totally wrong' },
      },
      {
        label: 'Approve & Merge',
        action: { type: 'Comment', body: 'approved & merged' },
      },
    );
  }
  if (
    project.statusOptions?.some(
      (option) => option.name === 'Awaiting Workspace',
    )
  ) {
    actions.push({
      label: 'ok & Awaiting Workspace',
      action: { type: 'OkAndAwaitingWorkspace' },
    });
  }
  actions.push(
    { label: 'Close as not planned', action: { type: 'CloseNotPlanned' } },
    { label: 'Close', action: { type: 'Close' } },
  );
  return actions;
};
