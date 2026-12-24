import { useParams } from '@tanstack/react-router';
import { parseProjectTabName } from '../../domain/ProjectTabUrlSegment';
import { ItemTabPage } from './items';
import type { ItemTabName } from './items/domain/itemTabList';

const itemTabs: Record<string, ItemTabName> = {
  'todo-by-human': 'Todo by human',
  prs: 'Awaiting Owner',
  'failed-preparation': 'Failed Preparation',
  'workflow-blocker': 'Workflow Blocker',
  queued: 'Queued',
};
export const ProjectTabPage = () => {
  const { tabSegment, pjcode } = useParams({ strict: false }) as {
    tabSegment?: string;
    pjcode?: string;
  };
  const tabName = itemTabs[tabSegment ?? ''];
  if (tabName && !pjcode)
    return <p className="console-list-message">Loading list...</p>;
  if (tabName && pjcode)
    return (
      <ItemTabPage
        pjcode={pjcode ?? ''}
        screenUrl={`/projects/${pjcode ?? ''}/${tabSegment}`}
        tabName={tabName}
      />
    );
  return <h2>{parseProjectTabName(tabSegment ?? '') ?? 'Not found'}</h2>;
};
