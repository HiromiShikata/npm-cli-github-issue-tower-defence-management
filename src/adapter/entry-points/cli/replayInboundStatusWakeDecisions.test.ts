import { replayInboundStatusWakeDecisionLines } from './replayInboundStatusWakeDecisions';

const config = {
  ownerSenderIds: ['owner@owner-domain.test'],
  ownMailboxDomains: ['fleet-domain.test'],
  targetStatusNames: ['Todo by human', 'Awaiting Owner'],
};

const line = (overrides: {
  messageId?: string;
  senderAddress?: string;
  personToUs?: boolean | null;
  status?: string | null;
}): string =>
  JSON.stringify({
    message: {
      messageId: overrides.messageId ?? 'message-1',
      channel: 'gmail',
      conversationId: 'conversation-1',
      senderAddress: overrides.senderAddress ?? 'person@client.test',
      senderDisplayName: 'Person',
      sentAtIso: '2026-12-29T02:00:00.000Z',
      subject: 'Hello',
      body: 'Body',
      isSentByMailbox: false,
    },
    personToUs:
      overrides.personToUs === undefined ? true : overrides.personToUs,
    issue: {
      status:
        overrides.status === undefined ? 'Awaiting Owner' : overrides.status,
      statusEnteredAtIso: '2026-12-29T01:00:00.000Z',
      isClosed: false,
      isPr: false,
      dependedIssueUrls: [],
    },
  });

describe('replayInboundStatusWakeDecisionLines', () => {
  it('prints one decision per input line in order', () => {
    const out = replayInboundStatusWakeDecisionLines(
      [
        line({ messageId: 'a' }),
        line({ messageId: 'b', personToUs: false }),
        line({ messageId: 'c', senderAddress: 'owner@owner-domain.test' }),
      ].join('\n'),
      config,
    ).map((text): unknown => JSON.parse(text));
    expect(out).toEqual([
      { messageId: 'a', decision: 'wake', reason: null },
      { messageId: 'b', decision: 'skip', reason: 'notHumanCounterparty' },
      { messageId: 'c', decision: 'skip', reason: 'notHumanCounterparty' },
    ]);
  });

  it('skips blank lines and a status outside the target set', () => {
    const out = replayInboundStatusWakeDecisionLines(
      `\n${line({ messageId: 'd', status: 'In Tmux by human' })}\n\n`,
      config,
    ).map((text): unknown => JSON.parse(text));
    expect(out).toEqual([
      { messageId: 'd', decision: 'skip', reason: 'statusNotTarget' },
    ]);
  });

  it('rejects a line whose model answer is not a boolean or null', () => {
    expect(() =>
      replayInboundStatusWakeDecisionLines(
        line({ messageId: 'e' }).replace(
          '"personToUs":true',
          '"personToUs":"yes"',
        ),
        config,
      ),
    ).toThrow('personToUs must be true, false or null');
  });
});
