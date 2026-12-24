import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import {
  OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
  OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';
import { issueOwnerDecisionHoldIsReleased } from './issueOwnerDecisionHoldIsReleased';

const evaluatedAt = new Date('2026-01-02T12:00:00Z');
const trustedAuthor = (author: string): boolean => author === 'trusted-agent';

const createIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'user/repo',
  number: 1,
  title: 'Test issue',
  state: 'OPEN',
  status: 'Awaiting Workspace',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/user/repo/issues/1',
  assignees: [],
  labels: [],
  org: 'user',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  author: 'user',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: 'developer',
  stateReason: null,
  ...overrides,
});

const createComment = (
  content: string,
  createdAt: string,
  author = 'owner',
): Comment => ({
  author,
  content,
  createdAt: new Date(createdAt),
  updatedAt: new Date(createdAt),
});

describe('issueOwnerDecisionHoldIsReleased', () => {
  it.each([
    OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
    OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE,
  ])('returns true for the owner-decision line %s', (ownerDecisionLine) => {
    const comments = [
      createComment(
        'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
        '2026-01-02T10:00:00Z',
        'trusted-agent',
      ),
      createComment(
        `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n${ownerDecisionLine}`,
        '2026-01-02T11:00:00Z',
      ),
    ];

    expect(
      issueOwnerDecisionHoldIsReleased({
        issue: createIssue(),
        comments,
        isTrustedAuthor: trustedAuthor,
        evaluatedAt,
      }),
    ).toBe(true);
  });

  it.each([
    {
      name: 'has no trigger comment',
      issue: createIssue(),
      comments: [],
    },
    {
      name: 'has a trigger comment without an owner-decision line',
      issue: createIssue(),
      comments: [
        createComment(
          REACTIVATION_TRIGGER_COMMENT_HEAD,
          '2026-01-02T11:00:00Z',
        ),
      ],
    },
    {
      name: 'has a trusted agent comment after the trigger comment',
      issue: createIssue(),
      comments: [
        createComment(
          `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n${OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE}`,
          '2026-01-02T10:00:00Z',
        ),
        createComment(
          'From: :robot: developer (model)\n```json\n{}\n```',
          '2026-01-02T11:00:00Z',
          'trusted-agent',
        ),
      ],
    },
    {
      name: 'has a depended issue URL',
      issue: createIssue({
        dependedIssueUrls: ['https://github.com/user/repo/issues/2'],
      }),
      comments: [
        createComment(
          `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n${OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE}`,
          '2026-01-02T11:00:00Z',
        ),
      ],
    },
    {
      name: 'has a pending trigger',
      issue: createIssue({ nextActionDate: new Date('2026-01-03T00:00:00Z') }),
      comments: [
        createComment(
          `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n${OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE}`,
          '2026-01-02T11:00:00Z',
        ),
      ],
    },
  ])('returns false when it $name', ({ issue, comments }) => {
    expect(
      issueOwnerDecisionHoldIsReleased({
        issue,
        comments,
        isTrustedAuthor: trustedAuthor,
        evaluatedAt,
      }),
    ).toBe(false);
  });
});
