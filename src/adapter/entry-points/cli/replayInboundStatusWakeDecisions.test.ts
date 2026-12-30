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
    commentedAtIso: '2026-12-29T03:00:00.000Z',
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

  it('derives the model answer from the gate answer with the same rule as the wake', () => {
    const withoutPersonToUs = (messageId: string, gate: unknown): string => {
      const parsed: unknown = JSON.parse(line({ messageId }));
      if (typeof parsed !== 'object' || parsed === null)
        throw new Error('fixture line is not an object');
      return JSON.stringify({ ...parsed, personToUs: undefined, gate });
    };
    const out = replayInboundStatusWakeDecisionLines(
      [
        withoutPersonToUs('ignored', { workNeeded: false, category: 'ignore' }),
        withoutPersonToUs('needsWork', { workNeeded: true }),
        withoutPersonToUs('personWritten', {
          workNeeded: true,
          writtenByPerson: true,
        }),
      ].join('\n'),
      config,
    ).map((text): unknown => JSON.parse(text));
    expect(out).toEqual([
      {
        messageId: 'ignored',
        decision: 'skip',
        reason: 'notHumanCounterparty',
      },
      {
        messageId: 'needsWork',
        decision: 'skip',
        reason: 'notHumanCounterparty',
      },
      { messageId: 'personWritten', decision: 'wake', reason: null },
    ]);
  });

  it('judges a comment written before the Status entry as not a trigger', () => {
    const out = replayInboundStatusWakeDecisionLines(
      line({ messageId: 'late' }).replace(
        '2026-12-29T03:00:00.000Z',
        '2026-12-29T00:30:00.000Z',
      ),
      config,
    ).map((text): unknown => JSON.parse(text));
    expect(out).toEqual([
      {
        messageId: 'late',
        decision: 'skip',
        reason: 'statusEnteredAfterComment',
      },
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
