import fs from 'fs';
import os from 'os';
import path from 'path';
import { userOAuthClient } from './googleUserOAuthClient';

describe('userOAuthClient', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'user-oauth-client-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const writeCredentialFile = (content: string): string => {
    const file = path.join(directory, 'oauth.json');
    fs.writeFileSync(file, content);
    return file;
  };

  it('sets the refresh token from a complete credential file', () => {
    const file = writeCredentialFile(
      JSON.stringify({
        client_id: 'client-id',
        client_secret: 'client-secret',
        refresh_token: 'refresh-token',
      }),
    );
    const client = userOAuthClient(file);
    expect(client._clientId).toBe('client-id');
    expect(client.credentials.refresh_token).toBe('refresh-token');
  });

  it.each([
    {
      name: 'without client_id',
      content: { client_secret: 's', refresh_token: 'r' },
    },
    {
      name: 'without client_secret',
      content: { client_id: 'i', refresh_token: 'r' },
    },
    {
      name: 'without refresh_token',
      content: { client_id: 'i', client_secret: 's' },
    },
    {
      name: 'as a JSON array',
      content: ['client_id', 'client_secret', 'refresh_token'],
    },
  ])('rejects a credential file $name and names the file', ({ content }) => {
    const file = writeCredentialFile(JSON.stringify(content));
    expect(() => userOAuthClient(file)).toThrow(
      `user OAuth credential file must contain client_id, client_secret and refresh_token: ${file}`,
    );
  });
});
