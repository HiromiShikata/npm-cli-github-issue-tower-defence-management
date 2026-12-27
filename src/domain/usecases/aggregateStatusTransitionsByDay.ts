import type { StatusTransitionRecord } from '../entities/StatusTransition';

export type DailyStatusTransitionSummary = {
  day: string;
  preparationEntryCount: number;
  reEntryCount: number;
  preparationIntervalMedianMinutes: number | null;
  firstPreparationToHandoffMedianMinutes: number | null;
};

const PREPARATION_STATUS = 'Preparation';

const HANDOFF_STATUSES: ReadonlySet<string> = new Set([
  'Awaiting Owner',
  'Awaiting Quality Check',
  'Done',
]);

type DailyAccumulator = {
  preparationEntryCount: number;
  reEntryCount: number;
  preparationIntervalMinutes: number[];
  firstPreparationToHandoffMinutes: number[];
};

const utcDayOf = (transitionedAt: string): string =>
  new Date(Date.parse(transitionedAt)).toISOString().slice(0, 10);

const minutesBetween = (fromAt: string, toAt: string): number =>
  (Date.parse(toAt) - Date.parse(fromAt)) / 60_000;

const medianOf = (values: number[]): number | null => {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle];
  }
  return (sorted[middle - 1] + sorted[middle]) / 2;
};

const timelinesByIssueUrl = (
  records: StatusTransitionRecord[],
): StatusTransitionRecord[][] => {
  const timelines = new Map<string, StatusTransitionRecord[]>();
  for (const record of records) {
    const timeline = timelines.get(record.issueUrl) ?? [];
    timeline.push(record);
    timelines.set(record.issueUrl, timeline);
  }
  return [...timelines.values()].map((timeline) =>
    [...timeline].sort(
      (a, b) => Date.parse(a.transitionedAt) - Date.parse(b.transitionedAt),
    ),
  );
};

export const aggregateStatusTransitionsByDay = (
  records: StatusTransitionRecord[],
): DailyStatusTransitionSummary[] => {
  const accumulatorByDay = new Map<string, DailyAccumulator>();
  const accumulatorOf = (day: string): DailyAccumulator => {
    const existing = accumulatorByDay.get(day);
    if (existing !== undefined) {
      return existing;
    }
    const created: DailyAccumulator = {
      preparationEntryCount: 0,
      reEntryCount: 0,
      preparationIntervalMinutes: [],
      firstPreparationToHandoffMinutes: [],
    };
    accumulatorByDay.set(day, created);
    return created;
  };

  for (const timeline of timelinesByIssueUrl(records)) {
    let entriesSeen = 0;
    timeline.forEach((record, index) => {
      if (record.toStatus !== PREPARATION_STATUS) {
        return;
      }
      const later = timeline.slice(index + 1);
      const accumulator = accumulatorOf(utcDayOf(record.transitionedAt));
      accumulator.preparationEntryCount += 1;
      if (entriesSeen > 0) {
        accumulator.reEntryCount += 1;
      }
      const leaving = later.find(
        (candidate) => candidate.fromStatus === PREPARATION_STATUS,
      );
      if (leaving !== undefined) {
        accumulator.preparationIntervalMinutes.push(
          minutesBetween(record.transitionedAt, leaving.transitionedAt),
        );
      }
      if (entriesSeen === 0) {
        const handoff = later.find((candidate) =>
          HANDOFF_STATUSES.has(candidate.toStatus),
        );
        if (handoff !== undefined) {
          accumulator.firstPreparationToHandoffMinutes.push(
            minutesBetween(record.transitionedAt, handoff.transitionedAt),
          );
        }
      }
      entriesSeen += 1;
    });
  }

  return [...accumulatorByDay.keys()].sort().map((day) => {
    const accumulator = accumulatorOf(day);
    return {
      day,
      preparationEntryCount: accumulator.preparationEntryCount,
      reEntryCount: accumulator.reEntryCount,
      preparationIntervalMedianMinutes: medianOf(
        accumulator.preparationIntervalMinutes,
      ),
      firstPreparationToHandoffMedianMinutes: medianOf(
        accumulator.firstPreparationToHandoffMinutes,
      ),
    };
  });
};
