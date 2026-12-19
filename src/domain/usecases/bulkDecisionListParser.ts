const GITHUB_ISSUE_URL_PATTERN =
  /https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/issues\/\d+(?!\d|#issuecomment-)/;
const ONE_LINE_DECISION_PATTERN =
  /^\s+- 判断 (\d+): (.*?)\s*割合が最も高い選択肢は `([^`]+)`/;
const DECISION_LINE_PATTERN = /^\s+- 判断 (\d+): (.*)$/;
const CHOICE_LINE_PATTERN = /^\s+- 最も割合の高い選択肢: `([^`]+)`/;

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
  const issueLines: { issueUrl: string; indentation: number }[] = [];
  const lines = commentBody.split('\n');
  const hasSectionHeadings = /^##\s/m.test(commentBody);
  let inCurrentReportSection = !hasSectionHeadings;
  for (const [lineIndex, line] of lines.entries()) {
    if (line.trim() === '') {
      continue;
    }
    if (/^##\s/.test(line)) {
      inCurrentReportSection = /^##\s+今の/.test(line);
      issueLines.length = 0;
      continue;
    }
    if (!inCurrentReportSection) {
      continue;
    }
    const oneLineDecisionMatch = ONE_LINE_DECISION_PATTERN.exec(line);
    const decisionMatch = DECISION_LINE_PATTERN.exec(line);
    const choiceMatch = CHOICE_LINE_PATTERN.exec(lines[lineIndex + 1] ?? '');
    if (
      oneLineDecisionMatch !== null ||
      (decisionMatch !== null && choiceMatch !== null)
    ) {
      const decisionNumber = Number(
        oneLineDecisionMatch?.[1] ?? decisionMatch?.[1],
      );
      const decisionText = oneLineDecisionMatch?.[2] ?? decisionMatch?.[2];
      const approvedOptionName = oneLineDecisionMatch?.[3] ?? choiceMatch?.[1];
      if (decisionText === undefined || approvedOptionName === undefined) {
        continue;
      }
      const indentation = line.search(/\S/);
      const issue = [...issueLines]
        .reverse()
        .find((candidate) => candidate.indentation <= indentation);
      if (issue === undefined) {
        continue;
      }
      const decisions = decisionsByIssueUrl.get(issue.issueUrl) ?? [];
      const decision: BulkDecision = {
        decisionNumber,
        decisionText,
        approvedOptionName,
      };
      const isDuplicate = decisions.some(
        (existing) =>
          existing.decisionNumber === decision.decisionNumber &&
          existing.approvedOptionName === decision.approvedOptionName,
      );
      if (!isDuplicate) {
        decisions.push(decision);
      }
      decisionsByIssueUrl.set(issue.issueUrl, decisions);
      continue;
    }
    const indentation = line.search(/\S/);
    const listItemText = line.trimStart().replace(/^- /, '');
    const urlMatch = GITHUB_ISSUE_URL_PATTERN.exec(listItemText);
    const markdownLinkMatch =
      /^\[[^\]]*\]\((https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/issues\/\d+(?!\d|#issuecomment-))\)/.exec(
        listItemText,
      );
    const issueUrl = markdownLinkMatch?.[1] ?? urlMatch?.[0];
    if (
      issueUrl !== undefined &&
      (urlMatch?.index === 0 || markdownLinkMatch !== null)
    ) {
      issueLines.push({
        issueUrl,
        indentation,
      });
    }
  }
  return [...decisionsByIssueUrl.entries()].map(([issueUrl, decisions]) => ({
    issueUrl,
    decisions,
  }));
};
