export const MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS =
  7 * 24 * 60 * 60 * 1000;

export type PreviousConsoleAccessToken = {
  token: string;
  expiresAt: Date;
};

export type PreviousConsoleAccessTokenResolution = {
  previous: PreviousConsoleAccessToken | null;
  warning: string | null;
};

const PREVIOUS_CONSOLE_ACCESS_TOKEN_EXPIRY_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const warningFor = (message: string): PreviousConsoleAccessTokenResolution => ({
  previous: null,
  warning: message,
});

export const resolvePreviousConsoleAccessToken = (input: {
  currentToken: string;
  previousToken: string | undefined;
  previousExpiresAt: string | undefined;
  now: Date;
}): PreviousConsoleAccessTokenResolution => {
  const hasPreviousToken =
    input.previousToken !== undefined && input.previousToken.length > 0;
  const hasPreviousExpiresAt =
    input.previousExpiresAt !== undefined && input.previousExpiresAt.length > 0;

  if (!hasPreviousToken && !hasPreviousExpiresAt) {
    return { previous: null, warning: null };
  }

  if (!hasPreviousToken || !hasPreviousExpiresAt) {
    return warningFor(
      'previousConsoleAccessToken and previousConsoleAccessTokenExpiresAt must be configured together.',
    );
  }

  const previousToken = input.previousToken;
  const previousExpiresAt = input.previousExpiresAt;
  if (
    typeof previousToken !== 'string' ||
    typeof previousExpiresAt !== 'string'
  ) {
    return warningFor(
      'previousConsoleAccessToken and previousConsoleAccessTokenExpiresAt must be configured together.',
    );
  }
  if (!PREVIOUS_CONSOLE_ACCESS_TOKEN_EXPIRY_PATTERN.test(previousExpiresAt)) {
    return warningFor(
      'previousConsoleAccessTokenExpiresAt must be a valid ISO UTC timestamp.',
    );
  }

  const parsedExpiresAt = Date.parse(previousExpiresAt);
  if (!Number.isFinite(parsedExpiresAt)) {
    return warningFor(
      'previousConsoleAccessTokenExpiresAt must be a valid ISO UTC timestamp.',
    );
  }

  if (
    parsedExpiresAt - input.now.getTime() >
    MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS
  ) {
    return warningFor(
      'previousConsoleAccessTokenExpiresAt must be no more than 7 days ahead of startup.',
    );
  }

  return {
    previous: {
      token: previousToken,
      expiresAt: new Date(parsedExpiresAt),
    },
    warning: null,
  };
};
