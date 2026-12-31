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

export const reportPreviousConsoleAccessTokenWarnings = (input: {
  warnings: readonly string[];
  reportError: (message: string) => void;
}): void => {
  for (const warning of input.warnings) {
    input.reportError(warning);
  }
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
    return {
      previous: {
        token: previousToken,
        expiresAt: new Date(
          input.now.getTime() + MAX_PREVIOUS_CONSOLE_ACCESS_TOKEN_LIFETIME_MS,
        ),
      },
      warning:
        'previousConsoleAccessTokenExpiresAt is more than 7 days ahead of startup and was shortened to 7 days after startup.',
    };
  }

  return {
    previous: {
      token: previousToken,
      expiresAt: new Date(parsedExpiresAt),
    },
    warning: null,
  };
};

export const resolvePreviousConsoleAccessTokens = (input: {
  currentToken: string;
  previousToken?: string;
  previousExpiresAt?: string;
  entries?: ReadonlyArray<{
    token: string | undefined;
    expiresAt: string | undefined;
  }>;
  now: Date;
}): { previous: PreviousConsoleAccessToken[]; warnings: string[] } => {
  const previous: PreviousConsoleAccessToken[] = [];
  const warnings: string[] = [];
  const legacyResolution = resolvePreviousConsoleAccessToken({
    currentToken: input.currentToken,
    previousToken: input.previousToken,
    previousExpiresAt: input.previousExpiresAt,
    now: input.now,
  });
  if (legacyResolution.previous !== null) {
    previous.push(legacyResolution.previous);
  }
  if (legacyResolution.warning !== null) {
    warnings.push(legacyResolution.warning);
  }

  for (const entry of input.entries ?? []) {
    if (entry.token === undefined && entry.expiresAt === undefined) {
      warnings.push(
        'previousConsoleAccessTokens entries must each set token and expiresAt.',
      );
      continue;
    }
    if (entry.token === input.currentToken) {
      warnings.push(
        'previousConsoleAccessTokens must not contain the current access token.',
      );
      continue;
    }
    if (
      entry.expiresAt !== undefined &&
      PREVIOUS_CONSOLE_ACCESS_TOKEN_EXPIRY_PATTERN.test(entry.expiresAt) &&
      Date.parse(entry.expiresAt) <= input.now.getTime()
    ) {
      continue;
    }
    const resolution = resolvePreviousConsoleAccessToken({
      currentToken: input.currentToken,
      previousToken: entry.token,
      previousExpiresAt: entry.expiresAt,
      now: input.now,
    });
    if (resolution.previous !== null) {
      previous.push(resolution.previous);
    }
    if (resolution.warning !== null) {
      warnings.push(resolution.warning);
    }
  }
  return { previous, warnings };
};
