export type BackfillCandidateIssue = {
  url: string;
  createdAt: string;
  updatedAt: string | null;
};

export const selectBackfillIssueUrls = (input: {
  issues: BackfillCandidateIssue[];
  since: string;
}): string[] => {
  const sinceMilliseconds = Date.parse(`${input.since}T00:00:00Z`);
  return input.issues
    .filter(
      (issue) =>
        Date.parse(issue.createdAt) >= sinceMilliseconds ||
        (issue.updatedAt !== null &&
          Date.parse(issue.updatedAt) >= sinceMilliseconds),
    )
    .map((issue) => issue.url);
};
