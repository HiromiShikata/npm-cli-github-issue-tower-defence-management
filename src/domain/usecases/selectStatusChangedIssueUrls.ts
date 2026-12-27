export type IssueStatusSnapshot = {
  url: string;
  status: string | null;
  statusEnteredAt?: Date | null;
};

const statusEnteredAtMillisecondsOf = (
  issue: IssueStatusSnapshot,
): number | null =>
  issue.statusEnteredAt ? issue.statusEnteredAt.getTime() : null;

export const selectStatusChangedIssueUrls = (input: {
  previousIssues: IssueStatusSnapshot[];
  currentIssues: IssueStatusSnapshot[];
}): string[] => {
  const previousByUrl = new Map(
    input.previousIssues.map((issue) => [issue.url, issue]),
  );
  return input.currentIssues
    .filter((issue) => {
      const previous = previousByUrl.get(issue.url);
      if (previous === undefined) {
        return true;
      }
      return (
        previous.status !== issue.status ||
        statusEnteredAtMillisecondsOf(previous) !==
          statusEnteredAtMillisecondsOf(issue)
      );
    })
    .map((issue) => issue.url);
};
