import { useParams } from '@tanstack/react-router';
import {
  CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
  DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS,
  parseConsoleCommentFoldSettings,
} from '../../domain/ConsoleDeviceSettings';
import { ProjectItemDetailView } from './adapter/presentation/ProjectItemDetailView';
import { useProjectItemDetailScreen } from './adapter/repository/useProjectItemDetailScreen';

export const ProjectItemDetailPage = () => {
  const params = useParams({ strict: false });
  const pjcode = params.pjcode ?? '';
  const projectItemId = params.projectItemId ?? '';
  const state = useProjectItemDetailScreen(pjcode, projectItemId);
  if (state.error) return <div role="alert">{state.error}</div>;
  if (state.notFound) return <div role="status">Item not found</div>;
  if (state.notReached && state.screen?.itemDetail?.detail === null)
    return (
      <div role="status">
        Unable to reach the server. No stored detail is available.
      </div>
    );
  if (!state.screen?.itemDetail?.detail)
    return <div role="status">Loading project item detail</div>;
  const stored = window.localStorage.getItem(
    CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
  );
  const foldSettings =
    stored === null
      ? DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS
      : parseConsoleCommentFoldSettings(stored).settings;
  return (
    <ProjectItemDetailView
      screen={state.screen}
      pendingReviewComments={state.pendingReviewComments}
      projectItemId={projectItemId}
      foldSettings={foldSettings}
      onSubmit={state.submit}
      notice={state.notice}
      issueOperationsEnabled={
        state.screen.itemDetail.detail.issueOperationsEnabled === true
      }
    />
  );
};
