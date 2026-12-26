import { useParams } from '@tanstack/react-router';
import { parseProjectTabName } from '../../domain/ProjectTabUrlSegment';
import { useConsoleDeviceSettings } from '../project-settings/adapter/repository/useConsoleDeviceSettings';

export const ProjectTabPage = () => {
  const { tabSegment } = useParams({ strict: false }) as {
    tabSegment?: string;
  };
  const storedSettings =
    useConsoleDeviceSettings().settings.awaitingOwnerListVisibility;
  const settings =
    typeof window === 'undefined'
      ? { showExecutiveSummaryAndActionButton: false }
      : storedSettings;
  const tabName = parseProjectTabName(tabSegment ?? '') ?? 'Not found';
  const tabLabel = tabName === 'AwaitingOwner' ? 'Awaiting Owner' : tabName;
  return (
    <section>
      <h2>{tabLabel}</h2>
      {tabName === 'AwaitingOwner' &&
        settings.showExecutiveSummaryAndActionButton && (
          <>
            <h3>Executive summary</h3>
            <button type="button">Action button</button>
          </>
        )}
    </section>
  );
};
