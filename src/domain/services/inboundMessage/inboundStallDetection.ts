export const isSourceStalled = (i: {
  lastSuccessAtIso: string | null;
  nowIso: string;
  thresholdMinutes: number;
}): boolean =>
  Date.parse(i.nowIso) -
    Date.parse(i.lastSuccessAtIso ?? `${i.nowIso.slice(0, 10)}T00:00:00Z`) >
  i.thresholdMinutes * 60000;
export const stallIssueTitle = (): string => 'inbound-message ingest stalled';
export const stallIssueBody = (
  stalled: Array<
    | { source: string; line: string }
    | { source: string; lastError: string | null }
  >,
): string =>
  [
    'Inbound message processing has not completed successfully.',
    ...stalled.map((s) =>
      `- ${s.source}: ${'line' in s ? s.line : (s.lastError ?? 'no error recorded')}`,
    ),
  ].join('\n');
export const shouldOpenStallIssue = (i: {
  stalled: boolean;
  openStallIssueUrl: string | null;
}): boolean => i.stalled && i.openStallIssueUrl === null;
