import { foldComments } from '../../domain/CommentFold';
import { useConsoleDeviceSettings } from '../project-settings/adapter/repository/useConsoleDeviceSettings';

export const ProjectItemDetailPage = () => {
  const settings = useConsoleDeviceSettings().settings.commentFold;
  const folded = foldComments([], settings);
  return (
    <section>
      <h2>Project item detail</h2>
      <h3>Comments</h3>
      <span>Oldest: {folded.oldestComments.length}</span>
      <span>Latest: {folded.latestComments.length}</span>
    </section>
  );
};
