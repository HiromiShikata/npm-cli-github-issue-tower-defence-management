import { SET_DEPENDED_ISSUE_URL_OPERATION_PATH } from '../lib/consoleApi';
import type { ConsoleActionKind } from './actionToast';
import { isDependedIssueSubmissionAction } from './consoleDependedIssueSubmission';

describe('isDependedIssueSubmissionAction', () => {
  type SubmissionCase = {
    name: string;
    kind: ConsoleActionKind;
    firstOfflineApiPath: string | undefined;
    expected: boolean;
  };

  const cases: SubmissionCase[] = [
    {
      name: 'a new-task depended issue submission',
      kind: { type: 'set_status', optionName: 'Awaiting Workspace' },
      firstOfflineApiPath: SET_DEPENDED_ISSUE_URL_OPERATION_PATH,
      expected: true,
    },
    {
      name: 'a Reactivation Trigger save that carries a depended issue URL step',
      kind: { type: 'reactivation_trigger' },
      firstOfflineApiPath: SET_DEPENDED_ISSUE_URL_OPERATION_PATH,
      expected: false,
    },
    {
      name: 'a Reactivation Trigger save whose first step is a triage write',
      kind: { type: 'reactivation_trigger' },
      firstOfflineApiPath: '/api/triage',
      expected: false,
    },
    {
      name: 'an action with no offline payload',
      kind: { type: 'issue_rename' },
      firstOfflineApiPath: undefined,
      expected: false,
    },
    {
      name: 'an action whose offline payload is another operation',
      kind: { type: 'set_story', optionName: 'TDPM Console port' },
      firstOfflineApiPath: '/api/triage',
      expected: false,
    },
  ];

  it.each(cases)(
    'returns $expected for $name',
    ({ kind, firstOfflineApiPath, expected }) => {
      expect(isDependedIssueSubmissionAction(kind, firstOfflineApiPath)).toBe(
        expected,
      );
    },
  );
});
