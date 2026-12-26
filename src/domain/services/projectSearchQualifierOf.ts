export const projectSearchQualifierOf = (projectUrl: string): string => {
  const match =
    /^https:\/\/github\.com\/(?:users|orgs)\/([^/]+)\/projects\/([0-9]+)$/.exec(
      projectUrl,
    );
  if (match === null)
    throw new Error('projectUrl must be a GitHub Project URL');
  return `project:${match[1]}/${match[2]}`;
};
