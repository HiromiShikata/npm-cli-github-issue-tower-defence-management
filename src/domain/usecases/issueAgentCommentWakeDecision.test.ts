import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  IN_TMUX_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { formatConsoleElapsedTimeLine } from './consoleElapsedTimeComment';
import { AGENT_COMMENT_WAKE_COMMENT_HEAD } from './dependencyNotificationCommentHeads';
import { agentCommentWakeDecisionOf } from './issueAgentCommentWakeDecision';

const OWNER_LOGIN = 'HiromiShikata';
const BOT_LOGIN = 'tdpm-bot';
const TRUSTED_AUTHORS = [OWNER_LOGIN, BOT_LOGIN];
const isTrustedAuthor = (author: string): boolean =>
  TRUSTED_AUTHORS.includes(author);
const AWAITING_QUALITY_CHECK_STATUS_NAME = 'Awaiting Quality Check';
const DEFAULT_TARGET_STATUS_NAMES = [
  TODO_STATUS_NAME,
  AWAITING_OWNER_STATUS_NAME,
];
const STATUS_ENTERED_AT = new Date('2026-12-05T18:00:00Z');
const at = (minutesAfterStatusEntered: number): Date =>
  new Date(STATUS_ENTERED_AT.getTime() + minutesAfterStatusEntered * 60_000);

const issueOf = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'example-org/example-repo',
  number: 1,
  title: 'Ordinary task',
  state: 'OPEN',
  status: TODO_STATUS_NAME,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/example-org/example-repo/issues/1',
  assignees: [],
  labels: [],
  org: 'example-org',
  repo: 'example-repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  author: OWNER_LOGIN,
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: 'developer',
  stateReason: null,
  statusEnteredAt: STATUS_ENTERED_AT,
  ...overrides,
});

const commentOf = (params: {
  id: string;
  author?: string;
  content: string;
  createdAt: Date;
}): Comment => ({
  id: params.id,
  author: params.author ?? OWNER_LOGIN,
  content: params.content,
  createdAt: params.createdAt,
  updatedAt: params.createdAt,
});

const AGENT_REPORT = 'From: :robot: reviewer (example-model)\n\nNew facts.';
const OWNER_COMMENT = 'Please look at this again.';
const SNOOZE_COMMENT = formatConsoleElapsedTimeLine({
  openedToActionMs: 1000,
  action: 'snooze',
});
const TDPM_REASON_COMMENT = `${AGENT_COMMENT_WAKE_COMMENT_HEAD}\n\n- https://github.com/example-org/example-repo/issues/1#issuecomment-900`;

const resultJsonReportOf = (agentName: string): string =>
  `From: :robot: ${agentName} (example-model)\n\nRecorded new facts.\n\n\`\`\`json\n{"status":"done"}\n\`\`\``;

type Expected =
  | { kind: 'wake'; triggeringCommentId: string }
  | { kind: 'skip'; reason: string };

describe('agentCommentWakeDecisionOf', () => {
  it.each<{
    name: string;
    issue?: Partial<Issue>;
    comments: Comment[];
    targetStatusNames?: readonly string[];
    expected: Expected;
  }>([
    {
      name: 'wakes on an agent comment after the Status entry when no owner action exists',
      comments: [
        commentOf({ id: '10', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '10' },
    },
    {
      name: 'wakes an Awaiting Owner issue the same way',
      issue: { status: AWAITING_OWNER_STATUS_NAME },
      comments: [
        commentOf({ id: '11', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '11' },
    },
    {
      name: 'wakes an Awaiting Quality Check issue only when it is a target status',
      issue: { status: AWAITING_QUALITY_CHECK_STATUS_NAME },
      comments: [
        commentOf({ id: '12', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      targetStatusNames: [
        TODO_STATUS_NAME,
        AWAITING_OWNER_STATUS_NAME,
        AWAITING_QUALITY_CHECK_STATUS_NAME,
      ],
      expected: { kind: 'wake', triggeringCommentId: '12' },
    },
    {
      name: 'skips an Awaiting Quality Check issue when the board has no such target status',
      issue: { status: AWAITING_QUALITY_CHECK_STATUS_NAME },
      comments: [
        commentOf({ id: '13', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'skip', reason: 'statusNotTarget' },
    },
    {
      name: 'skips a status outside the target list',
      issue: { status: IN_TMUX_STATUS_NAME },
      comments: [
        commentOf({ id: '14', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'skip', reason: 'statusNotTarget' },
    },
    {
      name: 'skips an Awaiting Workspace issue',
      issue: { status: AWAITING_WORKSPACE_STATUS_NAME },
      comments: [
        commentOf({ id: '15', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'skip', reason: 'statusNotTarget' },
    },
    {
      name: 'skips a closed issue',
      issue: { isClosed: true, state: 'CLOSED' },
      comments: [
        commentOf({ id: '16', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'skip', reason: 'closed' },
    },
    {
      name: 'skips a pull request',
      issue: { isPr: true },
      comments: [
        commentOf({ id: '17', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'skip', reason: 'pullRequest' },
    },
    {
      name: 'skips an issue with a Depended Issue URL',
      issue: {
        dependedIssueUrls: [
          'https://github.com/example-org/example-repo/issues/2',
        ],
      },
      comments: [
        commentOf({ id: '18', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'skip', reason: 'dependedIssueUrlSet' },
    },
    {
      name: 'wakes a meeting preparation and record issue like any other issue',
      issue: {
        title: '相手 との面談の準備と記録: 初回',
      },
      comments: [
        commentOf({ id: '19', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '19' },
    },
    {
      name: 'skips when the Status entry time is unknown',
      issue: { statusEnteredAt: null },
      comments: [
        commentOf({ id: '20', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'skip', reason: 'statusEnteredAtUnknown' },
    },
    {
      name: 'does not wake on an agent report posted before the Status entry',
      comments: [
        commentOf({ id: '21', content: AGENT_REPORT, createdAt: at(-5) }),
      ],
      expected: { kind: 'skip', reason: 'noAgentCommentAfterOwnerAction' },
    },
    {
      name: 'does not wake on an agent comment older than the latest owner comment',
      comments: [
        commentOf({ id: '22', content: AGENT_REPORT, createdAt: at(5) }),
        commentOf({ id: '23', content: OWNER_COMMENT, createdAt: at(10) }),
      ],
      expected: { kind: 'skip', reason: 'noAgentCommentAfterOwnerAction' },
    },
    {
      name: 'does not wake on an agent comment older than a console snooze',
      comments: [
        commentOf({ id: '24', content: AGENT_REPORT, createdAt: at(5) }),
        commentOf({ id: '25', content: SNOOZE_COMMENT, createdAt: at(10) }),
      ],
      expected: { kind: 'skip', reason: 'noAgentCommentAfterOwnerAction' },
    },
    {
      name: 'wakes on an agent comment newer than the owner comment and the Status entry',
      comments: [
        commentOf({ id: '26', content: OWNER_COMMENT, createdAt: at(-30) }),
        commentOf({ id: '27', content: AGENT_REPORT, createdAt: at(5) }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '27' },
    },
    {
      name: 'names the earliest agent comment after the owner action as the trigger',
      comments: [
        commentOf({ id: '28', content: AGENT_REPORT, createdAt: at(8) }),
        commentOf({ id: '29', content: AGENT_REPORT, createdAt: at(6) }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '29' },
    },
    {
      name: 'does not count TDPM own reason comment as an agent comment',
      comments: [
        commentOf({
          id: '30',
          author: BOT_LOGIN,
          content: TDPM_REASON_COMMENT,
          createdAt: at(5),
        }),
      ],
      expected: { kind: 'skip', reason: 'noAgentCommentAfterOwnerAction' },
    },
    {
      name: 'does not count an agent comment from an untrusted author',
      comments: [
        commentOf({
          id: '31',
          author: 'outside-contributor',
          content: AGENT_REPORT,
          createdAt: at(5),
        }),
      ],
      expected: { kind: 'skip', reason: 'noAgentCommentAfterOwnerAction' },
    },
    {
      name: 'wakes on a result JSON report of another task agent with the same name as the issue Agent, posted after Awaiting Owner was entered',
      issue: { status: AWAITING_OWNER_STATUS_NAME, agent: 'general' },
      comments: [
        commentOf({
          id: '40',
          content: resultJsonReportOf('general'),
          createdAt: at(5),
        }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '40' },
    },
    {
      name: 'does not wake on a same-named agent result JSON comment requesting owner confirmation',
      issue: { status: AWAITING_OWNER_STATUS_NAME, agent: 'general' },
      comments: [
        commentOf({
          id: '47',
          content:
            'From: :robot: general (example-model)\n\n```json\n{"needOwnerConfirmationOrApproval":true}\n```',
          createdAt: at(5),
        }),
      ],
      expected: { kind: 'skip', reason: 'noAgentCommentAfterOwnerAction' },
    },
    {
      name: 'wakes on a same-named agent result JSON comment with no owner confirmation request',
      issue: { status: AWAITING_OWNER_STATUS_NAME, agent: 'general' },
      comments: [
        commentOf({
          id: '48',
          content: 'From: :robot: general (example-model)\n\n```json\n{}\n```',
          createdAt: at(5),
        }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '48' },
    },
    {
      name: 'wakes on a same-named agent comment with no result JSON block',
      issue: { status: AWAITING_OWNER_STATUS_NAME, agent: 'general' },
      comments: [
        commentOf({
          id: '49',
          content: 'From: :robot: general (example-model)\n\nNo JSON.',
          createdAt: at(5),
        }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '49' },
    },
    {
      name: 'wakes on a later same-named comment after an earlier owner confirmation request',
      issue: { status: AWAITING_OWNER_STATUS_NAME, agent: 'general' },
      comments: [
        commentOf({
          id: '50',
          content:
            'From: :robot: general (example-model)\n\n```json\n{"needOwnerConfirmationOrApproval":true}\n```',
          createdAt: at(5),
        }),
        commentOf({
          id: '51',
          content: 'From: :robot: general (example-model)\n\nNew facts.',
          createdAt: at(6),
        }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '51' },
    },
    {
      name: 'does not wake on the worker own report posted before Awaiting Owner was entered',
      issue: { status: AWAITING_OWNER_STATUS_NAME, agent: 'general' },
      comments: [
        commentOf({
          id: '41',
          content: resultJsonReportOf('general'),
          createdAt: at(-1),
        }),
      ],
      expected: { kind: 'skip', reason: 'noAgentCommentAfterOwnerAction' },
    },
    {
      name: 'does not wake on records written before and at the time of the owner ok',
      issue: { status: AWAITING_OWNER_STATUS_NAME, agent: 'general' },
      comments: [
        commentOf({
          id: '42',
          content: resultJsonReportOf('general'),
          createdAt: at(5),
        }),
        commentOf({ id: '43', content: 'ok', createdAt: at(10) }),
        commentOf({
          id: '44',
          content: resultJsonReportOf('general'),
          createdAt: at(10),
        }),
      ],
      expected: { kind: 'skip', reason: 'noAgentCommentAfterOwnerAction' },
    },
    {
      name: 'wakes on a record written after the owner ok while the issue is still waiting',
      issue: { status: AWAITING_OWNER_STATUS_NAME, agent: 'general' },
      comments: [
        commentOf({ id: '45', content: 'ok', createdAt: at(10) }),
        commentOf({
          id: '46',
          content: resultJsonReportOf('general'),
          createdAt: at(11),
        }),
      ],
      expected: { kind: 'wake', triggeringCommentId: '46' },
    },
  ])('$name', ({ issue, comments, targetStatusNames, expected }) => {
    const decision = agentCommentWakeDecisionOf({
      issue: issueOf(issue),
      comments,
      targetStatusNames: targetStatusNames ?? DEFAULT_TARGET_STATUS_NAMES,
      isTrustedAuthor,
    });
    if (expected.kind === 'wake') {
      expect(decision.kind).toBe('wake');
      expect(
        decision.kind === 'wake' ? decision.triggeringComment.id : null,
      ).toBe(expected.triggeringCommentId);
      return;
    }
    expect(decision).toEqual({ kind: 'skip', reason: expected.reason });
  });
});
