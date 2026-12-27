export type ReactivationTriggerValue = {
  readonly dependedIssueUrls: readonly string[];
  readonly nextActionDate: string | null;
  readonly nextActionHour: number | null;
};

export const parseDependedIssueUrlsText = (text: string): string[] =>
  text
    .split(/[\n,]/)
    .map((url) => url.trim())
    .filter((url) => url.length > 0);

export const formatDependedIssueUrlsText = (urls: readonly string[]): string =>
  urls.join(',');

export const formatNextActionHourLabel = (hour: number): string =>
  `${String(hour).padStart(2, '0')}:00`;

export const isReactivationTriggerChanged = (
  current: ReactivationTriggerValue,
  draft: ReactivationTriggerValue,
): boolean =>
  current.dependedIssueUrls.length !== draft.dependedIssueUrls.length ||
  current.dependedIssueUrls.some(
    (url, index) => url !== draft.dependedIssueUrls[index],
  ) ||
  current.nextActionDate !== draft.nextActionDate ||
  current.nextActionHour !== draft.nextActionHour;

export const formatReactivationTriggerSavedMessage = (
  value: ReactivationTriggerValue,
): string => {
  const urlPart =
    value.dependedIssueUrls.length === 0
      ? 'no depended issue'
      : `depended issue ${value.dependedIssueUrls.join(', ')}`;
  const schedulePart =
    value.nextActionDate !== null && value.nextActionHour !== null
      ? `${value.nextActionDate} ${formatNextActionHourLabel(value.nextActionHour)} UTC`
      : value.nextActionDate !== null
        ? `${value.nextActionDate} (no hour)`
        : value.nextActionHour !== null
          ? `${formatNextActionHourLabel(value.nextActionHour)} UTC (no date)`
          : 'no next action date or hour';
  return `Reactivation Trigger saved: ${urlPart}, ${schedulePart}`;
};

export type ReactivationTriggerSaveStep =
  | { type: 'depended_issue_urls'; dependedIssueUrls: readonly string[] }
  | { type: 'next_action_date'; nextActionDate: string | null }
  | { type: 'next_action_hour'; nextActionHour: number | null };

export const reactivationTriggerSaveSteps = (
  current: ReactivationTriggerValue,
  draft: ReactivationTriggerValue,
): ReactivationTriggerSaveStep[] => {
  const steps: ReactivationTriggerSaveStep[] = [];
  const dependedIssueUrlsChanged =
    current.dependedIssueUrls.length !== draft.dependedIssueUrls.length ||
    current.dependedIssueUrls.some(
      (url, index) => url !== draft.dependedIssueUrls[index],
    );
  if (dependedIssueUrlsChanged) {
    steps.push({
      type: 'depended_issue_urls',
      dependedIssueUrls: draft.dependedIssueUrls,
    });
  }
  if (draft.nextActionDate !== current.nextActionDate) {
    steps.push({
      type: 'next_action_date',
      nextActionDate: draft.nextActionDate,
    });
  }
  if (draft.nextActionHour !== current.nextActionHour) {
    steps.push({
      type: 'next_action_hour',
      nextActionHour: draft.nextActionHour,
    });
  }
  return steps;
};
