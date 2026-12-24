import { UpdateIssueStatusByLabelUseCase } from './UpdateIssueStatusByLabelUseCase';

export const hasStatusLabelMismatch = (issue: {
  readonly status: string | null | undefined;
  readonly labels: readonly string[];
}): boolean =>
  issue.labels
    .filter((label) =>
      label
        .toLowerCase()
        .startsWith(UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX),
    )
    .some(
      (label) =>
        UpdateIssueStatusByLabelUseCase.normalizeStatus(
          label.slice(
            UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX.length,
          ),
        ) !==
        UpdateIssueStatusByLabelUseCase.normalizeStatus(issue.status ?? ''),
    );

export const statusLabelTargetNameOf = (
  issue: { status: string | null; labels: string[] },
  statuses: readonly { name: string }[],
): string | null => {
  if (!hasStatusLabelMismatch(issue)) {
    return null;
  }

  const normalizedIssueStatus = UpdateIssueStatusByLabelUseCase.normalizeStatus(
    issue.status ?? '',
  );
  const statusLabel = issue.labels.find(
    (label) =>
      label
        .toLowerCase()
        .startsWith(UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX) &&
      UpdateIssueStatusByLabelUseCase.normalizeStatus(
        label.slice(UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX.length),
      ) !== normalizedIssueStatus,
  );
  if (!statusLabel) {
    return null;
  }

  const targetStatusName = statusLabel.slice(
    UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX.length,
  );
  return (
    statuses.find(
      (status) =>
        UpdateIssueStatusByLabelUseCase.normalizeStatus(status.name) ===
        UpdateIssueStatusByLabelUseCase.normalizeStatus(targetStatusName),
    )?.name ?? null
  );
};
