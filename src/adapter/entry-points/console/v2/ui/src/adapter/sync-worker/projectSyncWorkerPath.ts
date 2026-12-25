export const projectCodeFromPathname = (pathname: string): string | null => {
  const prefix = '/v2/projects/';
  if (!pathname.startsWith(prefix)) return null;
  const encodedProjectCode = pathname.slice(prefix.length).split('/')[0];
  if (encodedProjectCode.length === 0) return null;
  try {
    const projectCode = decodeURIComponent(encodedProjectCode);
    return projectCode.length === 0 ? null : projectCode;
  } catch {
    return null;
  }
};
