export const isSourceStalled = (i: {
  lastSuccessAtIso: string | null;
  nowIso: string;
  thresholdMinutes: number;
}): boolean =>
  Date.parse(i.nowIso) -
    Date.parse(i.lastSuccessAtIso ?? `${i.nowIso.slice(0, 10)}T00:00:00Z`) >
  i.thresholdMinutes * 60000;
export const stallIssueTitle = (source: 'gmail' | 'chat'): string =>
  `inbound-message ingest stalled: ${source}`;
export const shouldOpenStallIssue = (i: {
  stalled: boolean;
  openStallIssueUrl: string | null;
}): boolean => i.stalled && i.openStallIssueUrl === null;
