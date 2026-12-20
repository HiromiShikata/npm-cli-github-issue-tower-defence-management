import fs from 'fs';
import { google } from 'googleapis';

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const userOAuthClient = (
  file: string,
): InstanceType<typeof google.auth.OAuth2> => {
  const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (
    !record(value) ||
    typeof value.client_id !== 'string' ||
    typeof value.client_secret !== 'string' ||
    typeof value.refresh_token !== 'string'
  )
    throw new Error(
      `user OAuth credential file must contain client_id, client_secret and refresh_token: ${file}`,
    );
  const client = new google.auth.OAuth2(value.client_id, value.client_secret);
  client.setCredentials({ refresh_token: value.refresh_token });
  return client;
};
