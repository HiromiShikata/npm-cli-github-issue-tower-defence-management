const GITHUB_ISSUE_URL_PATTERN =
  /https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/issues\/\d+/;
const TOP_LEVEL_BULLET_PATTERN = /^- /;
const DECISION_LINE_PATTERN =
  /^\s+- 判断 (\d+): (.*?)\s*割合が最も高い選択肢は `([^`]+)`/;

export type BulkDecision = {
  decisionNumber: number;
  decisionText: string;
  approvedOptionName: string;
};

export type BulkDecisionListItem = {
  issueUrl: string;
  decisions: BulkDecision[];
};

export const parseBulkDecisionList = (
  commentBody: string,
): BulkDecisionListItem[] => {
  const decisionsByIssueUrl = new Map<string, BulkDecision[]>();
  let currentIssueUrl: string | null = null;
  const hasSectionHeadings = /^##\s/m.test(commentBody);
  let inCurrentReportSection = !hasSectionHeadings;
  for (const line of commentBody.split('\n')) {
    if (line.trim() === '') {
      continue;
    }
    if (/^##\s/.test(line)) {
      inCurrentReportSection = /^##\s+今の/.test(line);
      currentIssueUrl = null;
      continue;
    }
    if (!inCurrentReportSection) {
      continue;
    }
    if (!/^\s/.test(line)) {
      currentIssueUrl = null;
    }
    if (TOP_LEVEL_BULLET_PATTERN.test(line)) {
      currentIssueUrl = null;
      continue;
    }
    const urlMatch = GITHUB_ISSUE_URL_PATTERN.exec(line);
    if (currentIssueUrl === null && urlMatch !== null) {
      currentIssueUrl = urlMatch[0];
      continue;
    }
    const decisionMatch = DECISION_LINE_PATTERN.exec(line);
    if (currentIssueUrl === null || decisionMatch === null) {
      continue;
    }
    const decisions = decisionsByIssueUrl.get(currentIssueUrl) ?? [];
    const decision: BulkDecision = {
      decisionNumber: Number(decisionMatch[1]),
      decisionText: decisionMatch[2],
      approvedOptionName: decisionMatch[3],
    };
    const isDuplicate = decisions.some(
      (existing) =>
        existing.decisionNumber === decision.decisionNumber &&
        existing.approvedOptionName === decision.approvedOptionName,
    );
    if (!isDuplicate) {
      decisions.push(decision);
    }
    decisionsByIssueUrl.set(currentIssueUrl, decisions);
  }
  return [...decisionsByIssueUrl.entries()].map(([issueUrl, decisions]) => ({
    issueUrl,
    decisions,
  }));
};
