export type ConsoleProjectPreparationLimitSource = {
  listProjectCodes: () => Promise<string[]>;
  readMaximumPreparingIssuesCount: (
    projectCode: string,
  ) => Promise<number | null>;
};
