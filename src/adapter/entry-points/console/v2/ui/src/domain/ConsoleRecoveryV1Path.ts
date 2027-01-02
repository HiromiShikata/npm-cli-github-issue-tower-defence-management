import { buildV1ProjectTabPath } from './ConsoleRoutePath';
import { parseProjectTabName } from './ProjectTabUrlSegment';

export const decideConsoleRecoveryV1Path = (pathname: string): string => {
  const match = /^\/v2\/projects\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (!match) return '/';

  const encodedProjectCode = match[1];
  const tabSegment = match[2];
  if (!encodedProjectCode || !tabSegment) return '/';

  const tabName = parseProjectTabName(tabSegment);
  if (!tabName) return '/';

  try {
    return buildV1ProjectTabPath({
      pjcode: decodeURIComponent(encodedProjectCode),
      tabName,
    });
  } catch (error) {
    console.error(error);
    return '/';
  }
};
