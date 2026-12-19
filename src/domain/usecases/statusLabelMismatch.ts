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
