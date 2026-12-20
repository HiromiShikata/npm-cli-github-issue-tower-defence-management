import { googleServiceAccountClient } from './googleServiceAccountClient';

describe('googleServiceAccountClient', () => {
  it('constructs a delegated JWT with the configured key, subject, and Chat spaces scope', () => {
    const jwtConstructor = jest.fn((options: unknown) => options);
    const client = googleServiceAccountClient(
      {
        chatServiceAccountKeyFilePath: '/tmp/chat-service-account.json',
        chatDelegatedUserEmail: 'mailbox.user@example.com',
      },
      jwtConstructor,
    );

    expect(client).toEqual({
      keyFile: '/tmp/chat-service-account.json',
      subject: 'mailbox.user@example.com',
      scopes: ['https://www.googleapis.com/auth/chat.spaces'],
    });
    expect(jwtConstructor).toHaveBeenCalledWith({
      keyFile: '/tmp/chat-service-account.json',
      subject: 'mailbox.user@example.com',
      scopes: ['https://www.googleapis.com/auth/chat.spaces'],
    });
  });
});
