import {
  Outlet,
  useLocation,
  useNavigate,
  useParams,
} from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import {
  readStoredConsoleVersionValue,
  writeStoredConsoleVersionValue,
} from '../../adapter/repository/browserConsoleVersionStorage';
import { useRejectedOperationCount } from '../../adapter/repository/useRejectedOperationCount';
import { parseConsoleVersionPreference } from '../../domain/ConsoleVersion';
import { parseProjectTabName } from '../../domain/ProjectTabUrlSegment';
import { decideConsoleVersionStartupRedirect } from '../../usecase/consoleVersionStartupRedirect';
import { switchConsoleVersion } from '../../usecase/switchConsoleVersion';
import { ConsoleHeader } from './adapter/presentation/ConsoleHeader';

export const AppShell = () => {
  const params = useParams({ strict: false }) as {
    pjcode?: string;
    tabSegment?: string;
  };
  const pjcode = params.pjcode ?? '';
  const screenUrl = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const parsedTabName = parseProjectTabName(params.tabSegment ?? '');
  const tabName = parsedTabName ?? 'TodoByHuman';
  const isKnownTab = params.tabSegment === undefined || parsedTabName !== null;
  const [selectedVersion, setSelectedVersion] = useState(() =>
    parseConsoleVersionPreference(readStoredConsoleVersionValue()),
  );
  const rejectedOperationCount = useRejectedOperationCount(pjcode, screenUrl);

  const handleOpenSettings = () => {
    void navigate({
      to: '/projects/$pjcode/settings',
      params: { pjcode },
    });
  };

  useEffect(() => {
    if (!isKnownTab || pjcode === '') return;
    const redirectPath = decideConsoleVersionStartupRedirect({
      storedValue: readStoredConsoleVersionValue(),
      pjcode,
      tabName,
    });
    if (redirectPath !== null) window.location.replace(redirectPath);
  }, [isKnownTab, pjcode, tabName]);

  const handleSelectVersion = (selected: typeof selectedVersion) => {
    setSelectedVersion(selected);
    switchConsoleVersion(
      {
        writeStoredValue: writeStoredConsoleVersionValue,
        navigateTo: (path) => window.location.assign(path),
      },
      { selected, pjcode, tabName },
    );
  };

  if (!isKnownTab) return <div role="status">Not found</div>;
  return (
    <div className="flex min-h-dvh flex-col bg-[#0d1117]">
      <ConsoleHeader
        pjcode={pjcode}
        tabName={tabName}
        selectedVersion={selectedVersion}
        rejectedOperationCount={rejectedOperationCount}
        onSelectVersion={handleSelectVersion}
        onOpenSettings={handleOpenSettings}
      />
      <main className="flex-1 p-4 text-[#e6edf3]">
        <Outlet />
      </main>
    </div>
  );
};
