export type ConsoleProjectItemLocation = {
  url: string;
  title: string;
  labels: string[];
  isPullRequest: boolean;
  updatedAt: Date;
};

export type ConsoleProjectItemLocateResult =
  | { kind: 'found'; location: ConsoleProjectItemLocation }
  | { kind: 'unknownProject' }
  | { kind: 'unknownItem' };

export type ConsoleProjectItemLocator = {
  locate: (
    projectCode: string,
    projectItemId: string,
  ) => Promise<ConsoleProjectItemLocateResult>;
};
