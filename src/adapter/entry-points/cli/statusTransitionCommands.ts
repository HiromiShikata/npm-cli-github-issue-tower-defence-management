import type { Issue } from '../../../domain/entities/Issue';
import { aggregateStatusTransitionsByDay } from '../../../domain/usecases/aggregateStatusTransitionsByDay';
import { renderDailyStatusTransitionSummaryCsv } from '../../../domain/usecases/renderDailyStatusTransitionSummaryCsv';
import { selectBackfillIssueUrls } from '../../../domain/usecases/selectBackfillIssueUrls';
import type { StatusTransitionRecorder } from '../../repositories/statusTransitionRecorder';
import { NodeFileStatusTransitionLog } from '../../repositories/NodeFileStatusTransitionLog';

const SINCE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const parseBackfillSince = (value: string): string => {
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  if (
    !SINCE_PATTERN.test(value) ||
    Number.isNaN(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== value
  ) {
    throw new Error(
      `--since must be a real calendar date in YYYY-MM-DD form, got: ${value}`,
    );
  }
  return value;
};

export const renderStatusTransitionCsvOfFile = async (
  filePath: string,
): Promise<string> => {
  const records = await new NodeFileStatusTransitionLog(filePath).readAll();
  return renderDailyStatusTransitionSummaryCsv(
    aggregateStatusTransitionsByDay(records),
  );
};

export const backfillStatusTransitionsOfIssues = async (input: {
  issues: Issue[];
  since: string;
  recorder: StatusTransitionRecorder;
}) => {
  const selectedIssueUrls = selectBackfillIssueUrls({
    issues: input.issues
      .filter((issue) => issue.isPr !== true)
      .map((issue) => ({
        url: issue.url,
        createdAt: issue.createdAt.toISOString(),
        updatedAt: issue.updatedAt ? issue.updatedAt.toISOString() : null,
      })),
    since: input.since,
  });
  const result = await input.recorder.recordChangedIssueUrls(selectedIssueUrls);
  return { selectedIssueUrls, result };
};
