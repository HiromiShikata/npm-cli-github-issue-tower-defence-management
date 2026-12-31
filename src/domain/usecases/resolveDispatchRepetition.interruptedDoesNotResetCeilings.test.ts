import { SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE } from './autoStatusCheckComments';
import {
  DISPATCH_LOOP_REPORT_CEILING,
  resolveDispatchRepetition,
} from './resolveDispatchRepetition';

type TestComment = { author: string; content: string; createdAt: Date };

const trustAll = (): boolean => true;
const CREATED_AT = new Date('2026-12-29T00:00:00Z');

const stalledReport = (): TestComment => ({
  author: 'bot',
  content:
    'From: :robot: developer (model)\n\n```json\n{}\n```\n\nSame report body.',
  createdAt: CREATED_AT,
});

const advancingReport = (index: number): TestComment => ({
  author: 'bot',
  content: `From: :robot: developer (model)\n\n\`\`\`json\n{}\n\`\`\`\n\nProgress step ${index} at https://example.com/progress/${index}`,
  createdAt: CREATED_AT,
});

const interruptedMarker = (): TestComment => ({
  author: 'bot',
  content: SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
  createdAt: CREATED_AT,
});

const resolveAfter = (comments: TestComment[]) =>
  resolveDispatchRepetition({
    dependedIssueUrls: [],
    agentFieldValue: null,
    comments,
    isTrustedAuthor: trustAll,
    thresholdForAutoReject: 3,
    thresholdForDispatchLoop: 6,
    currentDispatchHasNoReportRejection: false,
    sessionEndedWithoutCompletingTurn: true,
  });

describe('an interrupted dispatch does not reset the dispatch loop ceilings', () => {
  it('escalates the dispatch loop when the reports of the cycle reach the threshold and the last dispatch was interrupted', () => {
    const reports = Array.from({ length: 6 }, () => stalledReport());
    const result = resolveAfter([...reports, interruptedMarker()]);
    expect(result.type).toBe('escalateDispatchLoop');
  });

  it('counts reports across interrupted dispatches that each posted a progress report', () => {
    const comments: TestComment[] = [];
    for (let index = 0; index < 6; index += 1) {
      comments.push(stalledReport(), interruptedMarker());
    }
    expect(resolveAfter(comments).type).toBe('escalateDispatchLoop');
  });

  it('escalates at the report ceiling even when the last dispatch was interrupted', () => {
    const comments: TestComment[] = Array.from(
      { length: DISPATCH_LOOP_REPORT_CEILING },
      (_, index) => advancingReport(index),
    );
    comments.push(interruptedMarker());
    expect(resolveAfter(comments).type).toBe('escalateDispatchLoop');
  });

  it('still returns sessionInterruptedBeforeCompletion below every ceiling', () => {
    expect(resolveAfter([interruptedMarker()]).type).toBe(
      'sessionInterruptedBeforeCompletion',
    );
  });
});
