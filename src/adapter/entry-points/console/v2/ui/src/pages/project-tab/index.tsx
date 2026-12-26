import { useLocation, useParams } from '@tanstack/react-router';
import { parseProjectTabName } from '../../domain/ProjectTabUrlSegment';
import { StoryTabPage } from './stories';

export const ProjectTabPage = () => {
  const { pjcode, tabSegment } = useParams({ strict: false }) as {
    pjcode?: string;
    tabSegment?: string;
  };
  const screenUrl = useLocation({ select: (location) => location.pathname });
  const tabName = parseProjectTabName(tabSegment ?? '');
  if (tabName === 'Stories')
    return <StoryTabPage pjcode={pjcode ?? ''} screenUrl={screenUrl} />;
  return <h2>{tabName ?? 'Not found'}</h2>;
};
