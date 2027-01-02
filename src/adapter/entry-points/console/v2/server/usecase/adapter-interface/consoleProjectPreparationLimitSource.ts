export type ConsoleProjectPreparationLimitSource = {
  listProjectCodes: () => Promise<string[]>;
  listProjects?: () => Promise<Array<{ pjcode: string; name: string }>>;
  readMaximumPreparingIssuesCount: (
    projectCode: string,
  ) => Promise<number | null>;
};
