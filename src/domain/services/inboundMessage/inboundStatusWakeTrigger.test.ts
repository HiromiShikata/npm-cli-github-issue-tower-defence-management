import { Issue } from '../../entities/Issue';
import { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_QUALITY_CHECK_STATUS_NAME,
  IN_TMUX_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../../entities/WorkflowStatus';
import {
  humanCounterpartyVerdictOf,
  inboundStatusWakeDecisionOf,
  isBulkByHeadersOf,
  PersonToUsJudgement,
} from './inboundStatusWakeTrigger';

const OWN_GROUP_HEADERS = [
  'Precedence: list',
  'List-ID: Team Group <team.fleet-domain.test>',
  'List-Unsubscribe: <https://groups.google.com/unsubscribe>',
].join('\n');
const NEWSLETTER_HEADERS = [
  'List-ID: News <news.vendor.test>',
  'List-Unsubscribe: <https://vendor.test/unsubscribe>',
].join('\n');

const OWNER_ADDRESS = 'owner@owner-domain.test';
const FLEET_DOMAIN = 'fleet-domain.test';
const TARGET_STATUS_NAMES = [
  TODO_STATUS_NAME,
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_QUALITY_CHECK_STATUS_NAME,
];
const STATUS_ENTERED_AT = new Date('2026-12-29T01:00:00Z');
const SENT_AFTER_ENTRY_IN_ISO = '2026-12-29T02:00:00.000Z';
const COMMENTED_AFTER_ENTRY = new Date('2026-12-29T02:00:00Z');

const messageOf = (
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'counterparty@client-domain.test',
  senderDisplayName: 'Counterparty Person',
  sentAtIso: SENT_AFTER_ENTRY_IN_ISO,
  subject: 'Question about the order',
  body: 'Please reply.',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

const issueOf = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'example-org/example-repo',
  number: 1,
  title: 'Ordinary task',
  state: 'OPEN',
  status: AWAITING_OWNER_STATUS_NAME,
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
  createdAt: new Date('2026-12-28T00:00:00Z'),
  author: 'agent-bot',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  statusEnteredAt: STATUS_ENTERED_AT,
  ...overrides,
});

const decisionOf = (params: {
  issue?: Partial<Issue>;
  message?: Partial<InboundMessage>;
  personToUs?: PersonToUsJudgement;
  commentedAt?: Date;
}) =>
  inboundStatusWakeDecisionOf({
    issue: issueOf(params.issue),
    targetStatusNames: TARGET_STATUS_NAMES,
    message: messageOf(params.message),
    ownerSenderIds: [OWNER_ADDRESS],
    ownMailboxDomains: [FLEET_DOMAIN],
    personToUs: params.personToUs === undefined ? true : params.personToUs,
    commentedAt: params.commentedAt ?? COMMENTED_AFTER_ENTRY,
  });

describe('humanCounterpartyVerdictOf', () => {
  const verdictOf = (
    message: Partial<InboundMessage>,
    personToUs: PersonToUsJudgement = null,
  ) =>
    humanCounterpartyVerdictOf({
      message: messageOf(message),
      ownerSenderIds: [OWNER_ADDRESS],
      ownMailboxDomains: [FLEET_DOMAIN],
      personToUs,
    });

  const cases: {
    name: string;
    message: Partial<InboundMessage>;
    expected: ReturnType<typeof verdictOf>;
  }[] = [
    {
      name: 'a plain counterparty message without a model answer is human when no exclusion matches',
      message: {},
      expected: { kind: 'human' },
    },
    {
      name: 'a message sent by the mailbox is a fleet message',
      message: { isSentByMailbox: true },
      expected: { kind: 'notHuman', reason: 'fleetSender' },
    },
    {
      name: 'a sender on a fleet mailbox domain is a fleet message',
      message: { senderAddress: `agent@${FLEET_DOMAIN}` },
      expected: { kind: 'notHuman', reason: 'fleetSender' },
    },
    {
      name: 'a sender listed as an owner address is an owner message',
      message: { senderAddress: OWNER_ADDRESS },
      expected: { kind: 'notHuman', reason: 'ownerSender' },
    },
    {
      name: 'a bulk mail with an unsubscribe header is not human',
      message: { hasSenderUnsubscribeHeader: true },
      expected: { kind: 'notHuman', reason: 'bulkSender' },
    },
    {
      name: 'an automatic notice address is not human',
      message: { senderAddress: 'noreply@vendor.test' },
      expected: { kind: 'notHuman', reason: 'automaticSender' },
    },
    {
      name: 'a relayed sender display name is not human',
      message: { senderDisplayName: 'Counterparty via Relay Service' },
      expected: { kind: 'notHuman', reason: 'relayedSender' },
    },
    {
      name: 'a calendar decline by an outside attendee is human without a model answer',
      message: { origin: 'calendarDecline' },
      expected: { kind: 'human' },
    },
    {
      name: 'a calendar decline by the owner is not human',
      message: { origin: 'calendarDecline', senderAddress: OWNER_ADDRESS },
      expected: { kind: 'notHuman', reason: 'ownerSender' },
    },
    {
      name: 'a calendar decline by a fleet account is not human',
      message: {
        origin: 'calendarDecline',
        senderAddress: `agent@${FLEET_DOMAIN}`,
      },
      expected: { kind: 'notHuman', reason: 'fleetSender' },
    },
    {
      name: 'a calendar RSVP notice is not human',
      message: {
        subject:
          'Accepted: Quarterly Planning Sync @ Tue Dec 29, 2026 10:00 - 11:00 (GMT+09:00) (Example Zone)',
        senderAddress: 'calendar-notification@google.com',
      },
      expected: { kind: 'notHuman', reason: 'calendarNotice' },
    },
  ];

  test.each(cases)('$name', ({ message, expected }) => {
    expect(verdictOf(message)).toEqual(expected);
  });

  test.each([
    {
      name: 'a personal reply through the own group is human',
      message: { originalHeaderText: OWN_GROUP_HEADERS },
      personToUs: true,
      expected: { kind: 'human' },
    },
    {
      name: 'a newsletter through the own group is not human',
      message: { originalHeaderText: OWN_GROUP_HEADERS },
      personToUs: false,
      expected: { kind: 'notHuman', reason: 'modelNotPersonToUs' },
    },
    {
      name: 'a list header from another list makes the mail bulk without a model answer',
      message: { originalHeaderText: NEWSLETTER_HEADERS },
      personToUs: null,
      expected: { kind: 'notHuman', reason: 'bulkSender' },
    },
    {
      name: 'a list header from another list stays bulk even with a model answer of yes',
      message: { originalHeaderText: NEWSLETTER_HEADERS },
      personToUs: true,
      expected: { kind: 'notHuman', reason: 'bulkSender' },
    },
    {
      name: 'a no-reply address stays automatic even with a model answer of yes',
      message: { senderAddress: 'noreply@vendor.test' },
      personToUs: true,
      expected: { kind: 'notHuman', reason: 'automaticSender' },
    },
    {
      name: 'a plain counterparty message with a model answer of yes is human',
      message: {},
      personToUs: true,
      expected: { kind: 'human' },
    },
    {
      name: 'a model answer that it is not written to us is not human',
      message: {},
      personToUs: false,
      expected: { kind: 'notHuman', reason: 'modelNotPersonToUs' },
    },
  ])('$name', ({ message, personToUs, expected }) => {
    expect(verdictOf(message, personToUs)).toEqual(expected);
  });
});

describe('isBulkByHeadersOf', () => {
  test('ignores the list headers the own group added', () => {
    expect(
      isBulkByHeadersOf({
        message: messageOf({ originalHeaderText: OWN_GROUP_HEADERS }),
        ownMailboxDomains: [FLEET_DOMAIN],
      }),
    ).toBe(false);
  });

  test('falls back to the unsubscribe flag without header text', () => {
    expect(
      isBulkByHeadersOf({
        message: messageOf({ hasSenderUnsubscribeHeader: true }),
        ownMailboxDomains: [FLEET_DOMAIN],
      }),
    ).toBe(true);
  });
});

describe('inboundStatusWakeDecisionOf', () => {
  test('a counterparty reply through the own group wakes its item', () => {
    expect(
      decisionOf({
        message: { originalHeaderText: OWN_GROUP_HEADERS },
        personToUs: true,
      }),
    ).toEqual({ kind: 'wake' });
  });

  test('a newsletter through the own group does not wake its item', () => {
    expect(
      decisionOf({
        message: { originalHeaderText: OWN_GROUP_HEADERS },
        personToUs: false,
      }),
    ).toEqual({ kind: 'skip', reason: 'notHumanCounterparty' });
  });

  test('a calendar decline by an outside attendee wakes its item', () => {
    expect(
      decisionOf({
        message: { origin: 'calendarDecline' },
        personToUs: null,
      }),
    ).toEqual({ kind: 'wake' });
  });

  test('a missing model answer wakes its item when no exclusion matches', () => {
    expect(decisionOf({ personToUs: null })).toEqual({ kind: 'wake' });
  });

  test.each([
    { status: TODO_STATUS_NAME },
    { status: AWAITING_OWNER_STATUS_NAME },
    { status: AWAITING_QUALITY_CHECK_STATUS_NAME },
  ])('wakes an item in $status on a human message', ({ status }) => {
    expect(decisionOf({ issue: { status } })).toEqual({ kind: 'wake' });
  });

  test.each([
    {
      name: 'In Tmux by human is left as it is',
      issue: { status: IN_TMUX_STATUS_NAME },
      expected: { kind: 'skip', reason: 'statusNotTarget' },
    },
    {
      name: 'a closed issue is untouched',
      issue: { isClosed: true },
      expected: { kind: 'skip', reason: 'closed' },
    },
    {
      name: 'a pull request is untouched',
      issue: { isPr: true },
      expected: { kind: 'skip', reason: 'pullRequest' },
    },
    {
      name: 'an item with a Depended Issue URL stays as it is',
      issue: { dependedIssueUrls: ['https://github.com/o/r/issues/9'] },
      expected: { kind: 'skip', reason: 'dependedIssueUrlSet' },
    },
    {
      name: 'an unknown Status entry time is skipped',
      issue: { statusEnteredAt: null },
      expected: { kind: 'skip', reason: 'statusEnteredAtUnknown' },
    },
    {
      name: 'a comment written before the Status entry is not a trigger',
      commentedAt: new Date('2026-12-29T00:30:00Z'),
      expected: { kind: 'skip', reason: 'statusEnteredAfterComment' },
    },
    {
      name: 'a comment written at the Status entry time is a trigger',
      commentedAt: STATUS_ENTERED_AT,
      expected: { kind: 'wake' },
    },
    {
      name: 'a message sent before the Status entry and commented after it moves the item',
      message: { sentAtIso: '2026-12-29T00:30:00.000Z' },
      commentedAt: COMMENTED_AFTER_ENTRY,
      expected: { kind: 'wake' },
    },
    {
      name: 'an inbound counterparty message moves a meeting-titled issue',
      issue: { title: '相手との面談の準備と記録: 初回' },
      expected: { kind: 'wake' },
    },
    {
      name: 'an owner message does not move the item',
      message: { senderAddress: OWNER_ADDRESS },
      expected: {
        kind: 'skip',
        reason: 'notHumanCounterparty',
      },
    },
    {
      name: 'a bulk mail without a model answer does not move the item',
      message: { hasSenderUnsubscribeHeader: true },
      personToUs: null,
      expected: {
        kind: 'skip',
        reason: 'notHumanCounterparty',
      },
    },
  ])('$name', ({ issue, message, expected, personToUs, commentedAt }) => {
    expect(decisionOf({ issue, message, personToUs, commentedAt })).toEqual(
      expected,
    );
  });
});

describe('automated, bulk and fleet mail on a model answer', () => {
  const cases: {
    name: string;
    message: Partial<InboundMessage>;
    personToUs: PersonToUsJudgement;
    expectedVerdict: ReturnType<typeof humanCounterpartyVerdictOf>;
    expectedDecision: ReturnType<typeof inboundStatusWakeDecisionOf>;
  }[] = [
    {
      name: 'a no-reply automatic sender is not human even when the model says it is written to us',
      message: { senderAddress: 'noreply@vendor.test' },
      personToUs: true,
      expectedVerdict: { kind: 'notHuman', reason: 'automaticSender' },
      expectedDecision: { kind: 'skip', reason: 'notHumanCounterparty' },
    },
    {
      name: 'bulk headers not relayed by a Google Group are not human even when the model says it is written to us',
      message: { originalHeaderText: NEWSLETTER_HEADERS },
      personToUs: true,
      expectedVerdict: { kind: 'notHuman', reason: 'bulkSender' },
      expectedDecision: { kind: 'skip', reason: 'notHumanCounterparty' },
    },
    {
      name: 'a person writing through a Google Group with bulk headers stays human when the model says it is written to us',
      message: { originalHeaderText: OWN_GROUP_HEADERS },
      personToUs: true,
      expectedVerdict: { kind: 'human' },
      expectedDecision: { kind: 'wake' },
    },
    {
      name: 'a plain counterparty message stays human when the model says it is written to us',
      message: {},
      personToUs: true,
      expectedVerdict: { kind: 'human' },
      expectedDecision: { kind: 'wake' },
    },
  ];

  test('automated, bulk and fleet mail never moves an item, a counterparty message does', () => {
    const actual = cases.map(({ name, message, personToUs }) => ({
      name,
      verdict: humanCounterpartyVerdictOf({
        message: messageOf(message),
        ownerSenderIds: [OWNER_ADDRESS],
        ownMailboxDomains: [FLEET_DOMAIN],
        personToUs,
      }),
      decision: decisionOf({ message, personToUs }),
    }));
    const expected = cases.map(
      ({ name, expectedVerdict, expectedDecision }) => ({
        name,
        verdict: expectedVerdict,
        decision: expectedDecision,
      }),
    );
    expect(actual).toEqual(expected);
  });
});
