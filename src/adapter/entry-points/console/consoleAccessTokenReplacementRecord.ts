import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

export const CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;

export type ConsoleAccessTokenReplacementRecord = {
  currentTokenSha256: string | null;
  replacedTokens: ReadonlyArray<{ tokenSha256: string; replacedAt: Date }>;
};

const emptyRecord = (): ConsoleAccessTokenReplacementRecord => ({
  currentTokenSha256: null,
  replacedTokens: [],
});

export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

export const updateConsoleAccessTokenReplacementRecord = (input: {
  record: ConsoleAccessTokenReplacementRecord;
  currentToken: string;
  now: Date;
}): ConsoleAccessTokenReplacementRecord => {
  const currentTokenSha256 = sha256Hex(input.currentToken);
  const replacedTokens = input.record.replacedTokens.filter(
    ({ tokenSha256, replacedAt }) =>
      tokenSha256 !== currentTokenSha256 &&
      input.now.getTime() - replacedAt.getTime() <=
        CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS,
  );
  if (
    input.record.currentTokenSha256 !== null &&
    input.record.currentTokenSha256 !== currentTokenSha256
  ) {
    replacedTokens.push({
      tokenSha256: input.record.currentTokenSha256,
      replacedAt: input.now,
    });
  }
  return { currentTokenSha256, replacedTokens };
};

export const isConsoleAccessTokenInReplacementGrace = (input: {
  record: ConsoleAccessTokenReplacementRecord;
  presentedTokenSha256: string;
  now: Date;
}): boolean =>
  input.record.replacedTokens.some(({ tokenSha256, replacedAt }) => {
    const age = input.now.getTime() - replacedAt.getTime();
    return (
      tokenSha256 === input.presentedTokenSha256 &&
      age >= 0 &&
      age <= CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS
    );
  });

const isDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

const isUtcTimestamp = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value);

const readRecord = (
  filePath: string,
  now: Date,
): ConsoleAccessTokenReplacementRecord => {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (
    !isRecord(parsed) ||
    (parsed.currentTokenSha256 !== null &&
      !isDigest(parsed.currentTokenSha256)) ||
    !Array.isArray(parsed.replacedTokens)
  ) {
    throw new Error('invalid replacement record shape');
  }
  const replacedTokens = parsed.replacedTokens.map((entry) => {
    if (
      !isRecord(entry) ||
      !isDigest(entry.tokenSha256) ||
      typeof entry.replacedAt !== 'string' ||
      !isUtcTimestamp(entry.replacedAt)
    ) {
      throw new Error('invalid replacement record entry');
    }
    const replacedAt = new Date(entry.replacedAt);
    if (!Number.isFinite(replacedAt.getTime())) {
      throw new Error('invalid replacement record date');
    }
    return { tokenSha256: entry.tokenSha256, replacedAt };
  });
  return {
    currentTokenSha256: parsed.currentTokenSha256,
    replacedTokens: replacedTokens.filter(
      ({ replacedAt }) =>
        now.getTime() - replacedAt.getTime() <=
        CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS,
    ),
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const loadConsoleAccessTokenReplacementRecord = (input: {
  filePath: string;
  now: Date;
  reportError: (message: string) => void;
}): ConsoleAccessTokenReplacementRecord => {
  try {
    return readRecord(input.filePath, input.now);
  } catch (error) {
    input.reportError(String(error));
  }
  try {
    return readRecord(`${input.filePath}.bak`, input.now);
  } catch (error) {
    input.reportError(String(error));
    return emptyRecord();
  }
};

export const saveConsoleAccessTokenReplacementRecord = (input: {
  filePath: string;
  record: ConsoleAccessTokenReplacementRecord;
  reportError: (message: string) => void;
}): boolean => {
  try {
    fs.mkdirSync(path.dirname(input.filePath), { recursive: true });
    if (fs.existsSync(input.filePath)) {
      fs.copyFileSync(input.filePath, `${input.filePath}.bak`);
    }
    const temporaryPath = path.join(
      path.dirname(input.filePath),
      `.${path.basename(input.filePath)}.${process.pid}.${Math.random().toString(16).slice(2)}`,
    );
    try {
      fs.writeFileSync(
        temporaryPath,
        JSON.stringify({
          currentTokenSha256: input.record.currentTokenSha256,
          replacedTokens: input.record.replacedTokens.map(
            ({ tokenSha256, replacedAt }) => ({
              tokenSha256,
              replacedAt: replacedAt.toISOString(),
            }),
          ),
        }),
        { encoding: 'utf8', mode: 0o600 },
      );
      fs.renameSync(temporaryPath, input.filePath);
    } finally {
      try {
        fs.unlinkSync(temporaryPath);
      } catch (error) {
        if (fs.existsSync(temporaryPath)) {
          input.reportError(String(error));
        }
      }
    }
    return true;
  } catch (error) {
    input.reportError(String(error));
    return false;
  }
};

export const applyConsoleAccessTokenReplacementRecordAtStartup = (input: {
  filePath: string;
  currentToken: string;
  now: Date;
  reportError: (message: string) => void;
}): ConsoleAccessTokenReplacementRecord => {
  const record = updateConsoleAccessTokenReplacementRecord({
    record: loadConsoleAccessTokenReplacementRecord({
      filePath: input.filePath,
      now: input.now,
      reportError: input.reportError,
    }),
    currentToken: input.currentToken,
    now: input.now,
  });
  saveConsoleAccessTokenReplacementRecord({
    filePath: input.filePath,
    record,
    reportError: input.reportError,
  });
  return record;
};

export const defaultConsoleAccessTokenReplacementRecordFilePath = (input: {
  env: Record<string, string | undefined>;
  homeDirectory: string;
  configFilePath: string;
  port: number;
}): string => {
  const configuredStateDirectory = input.env.XDG_STATE_HOME?.trim();
  const stateDirectory =
    configuredStateDirectory ||
    path.join(input.homeDirectory, '.local', 'state');
  const instanceKey = sha256Hex(
    `${path.resolve(input.configFilePath)}\n${input.port}`,
  ).slice(0, 16);
  return path.join(
    stateDirectory,
    'github-issue-tower-defence-management',
    `console-access-token-replacement-record-${instanceKey}.json`,
  );
};
