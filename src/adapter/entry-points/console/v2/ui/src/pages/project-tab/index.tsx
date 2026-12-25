import { useParams } from '@tanstack/react-router';
import { parseProjectTabName } from '../../domain/ProjectTabUrlSegment';

export const ProjectTabPage = () => {
  const { tabSegment } = useParams({ strict: false }) as {
    tabSegment?: string;
  };
  return <h2>{parseProjectTabName(tabSegment ?? '') ?? 'Not found'}</h2>;
};
