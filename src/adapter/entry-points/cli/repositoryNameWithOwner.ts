export const repositoryNameWithOwnerOf = (
  projectRepositoriesByPjcode: Record<string, string[]> | null,
  dashboardProjectNames: readonly string[],
): string =>
  projectRepositoriesByPjcode?.[dashboardProjectNames[0] ?? '']?.[0] ?? '';
