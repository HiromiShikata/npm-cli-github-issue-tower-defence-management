import { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { InboundWorkNeedGateRepository } from './adapter-interfaces/InboundWorkNeedGateRepository';
import { askWrittenByPersonOf } from './askWrittenByPersonOf';

const MESSAGE: InboundMessage = {
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'counterparty@client-domain.test',
  senderDisplayName: null,
  sentAtIso: '2026-12-30T01:00:00.000Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
};

const repositoryReplying = (text: string): InboundWorkNeedGateRepository => ({
  judge: async () => ({
    text,
    inputTokens: 0,
    outputTokens: 0,
    latencyMs: 0,
  }),
});

const askWith = (repository: InboundWorkNeedGateRepository) =>
  askWrittenByPersonOf({
    repository,
    model: 'model',
    dutiesText: 'duties',
    criteriaText: 'criteria',
    message: MESSAGE,
  });

describe('askWrittenByPersonOf', () => {
  it('returns the written-by-person answer of the reply', async () => {
    expect(
      await askWith(
        repositoryReplying(
          '{"workNeeded":true,"duty":"d","reason":"r","writtenByPerson":true}',
        ),
      ),
    ).toBe(true);
  });

  it('returns null when the reply has no written-by-person answer', async () => {
    expect(
      await askWith(
        repositoryReplying('{"workNeeded":true,"duty":"d","reason":"r"}'),
      ),
    ).toBeNull();
  });

  it('returns null when the reply is not usable', async () => {
    expect(await askWith(repositoryReplying('no json here'))).toBeNull();
  });

  it('returns null without asking when no duty text is available', async () => {
    const judge = jest.fn();
    expect(
      await askWrittenByPersonOf({
        repository: { judge },
        model: 'model',
        dutiesText: '  ',
        criteriaText: 'criteria',
        message: MESSAGE,
      }),
    ).toBeNull();
    expect(judge).not.toHaveBeenCalled();
  });
});
