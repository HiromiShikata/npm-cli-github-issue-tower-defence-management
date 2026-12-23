import {
  gmailMessageToInboundMessage,
  type GmailMessageResource,
} from './inboundGmailMessage';

const gmailMessage = (
  headers: { name: string; value: string }[],
): GmailMessageResource => ({
  id: 'auto-submitted-message-1',
  threadId: 'auto-submitted-thread-1',
  internalDate: '1734048000000',
  labelIds: ['INBOX'],
  payload: {
    headers: [{ name: 'From', value: 'sender@example.com' }, ...headers],
  },
});

describe('gmailMessageToInboundMessage Auto-Submitted header parsing', () => {
  it('reads the Auto-Submitted header case-insensitively and trims its value', () => {
    const result = gmailMessageToInboundMessage(
      gmailMessage([{ name: 'aUtO-sUbMiTtEd', value: '  auto-replied  ' }]),
    );

    expect(result.autoSubmitted).toBe('auto-replied');
  });

  it('does not add autoSubmitted when the header is absent', () => {
    const result = gmailMessageToInboundMessage(gmailMessage([]));

    expect(result).not.toHaveProperty('autoSubmitted');
  });
});
