import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

export const CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;
export const CONSOLE_ACCESS_TOKEN_RECORD_WRITE_INTERVAL_MS = 60 * 60 * 1000;

export type ConsoleAccessTokenReplacedEntry = {
  tokenSha256: string;
  replacedAt: Date;
  lastAcceptedAt?: Date;
};

export type ConsoleAccessTokenReplacementRecord = {
  currentTokenSha256: string | null;
  replacedTokens: ReadonlyArray<ConsoleAccessTokenReplacedEntry>;
};

const emptyRecord = (): ConsoleAccessTokenReplacementRecord => ({
  currentTokenSha256: null,
  replacedTokens: [],
});

export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

const graceStartOf = (entry: ConsoleAccessTokenReplacedEntry): Date =>
  entry.lastAcceptedAt !== undefined &&
  entry.lastAcceptedAt.getTime() > entry.replacedAt.getTime()
    ? entry.lastAcceptedAt
    : entry.replacedAt;

const isWithinGrace = (
  entry: ConsoleAccessTokenReplacedEntry,
  now: Date,
): boolean =>
  now.getTime() - graceStartOf(entry).getTime() <=
  CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS;

export const updateConsoleAccessTokenReplacementRecord = (input: {
  record: ConsoleAccessTokenReplacementRecord;
  currentToken: string;
  now: Date;
  revokedTokenSha256s?: readonly string[];
}): ConsoleAccessTokenReplacementRecord => {
  const currentTokenSha256 = sha256Hex(input.currentToken);
  const revoked = new Set(input.revokedTokenSha256s ?? []);
  const replacedTokens = input.record.replacedTokens.filter(
    (entry) =>
      entry.tokenSha256 !== currentTokenSha256 &&
      !revoked.has(entry.tokenSha256) &&
      isWithinGrace(entry, input.now),
  );
  if (
    input.record.currentTokenSha256 !== null &&
    input.record.currentTokenSha256 !== currentTokenSha256 &&
    !revoked.has(input.record.currentTokenSha256)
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
  input.record.replacedTokens.some((entry) => {
    const age = input.now.getTime() - graceStartOf(entry).getTime();
    return (
      entry.tokenSha256 === input.presentedTokenSha256 &&
      age >= 0 &&
      age <= CONSOLE_ACCESS_TOKEN_GRACE_PERIOD_MS
    );
  });

const isDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

const isUtcTimestamp = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value);

const parseUtcTimestamp = (value: string): Date => {
  if (!isUtcTimestamp(value)) {
    throw new Error('invalid replacement record date');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error('invalid replacement record date');
  }
  return date;
};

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
      !(
        entry.lastAcceptedAt === undefined ||
        entry.lastAcceptedAt === null ||
        typeof entry.lastAcceptedAt === 'string'
      )
    ) {
      throw new Error('invalid replacement record entry');
    }
    const replacedAt = parseUtcTimestamp(entry.replacedAt);
    const lastAcceptedAt =
      typeof entry.lastAcceptedAt === 'string'
        ? parseUtcTimestamp(entry.lastAcceptedAt)
        : undefined;
    return {
      tokenSha256: entry.tokenSha256,
      replacedAt,
      lastAcceptedAt,
    };
  });
  return {
    currentTokenSha256: parsed.currentTokenSha256,
    replacedTokens: replacedTokens.filter((entry) => isWithinGrace(entry, now)),
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isReadableRecordFile = (filePath: string): boolean => {
  try {
    readRecord(filePath, new Date());
    return true;
  } catch {
    return false;
  }
};

export const loadConsoleAccessTokenReplacementRecord = (input: {
  filePath: string;
  mirrorFilePath?: string;
  now: Date;
  reportError: (message: string) => void;
}): ConsoleAccessTokenReplacementRecord => {
  const filePaths = [input.filePath, `${input.filePath}.bak`];
  if (input.mirrorFilePath !== undefined) {
    filePaths.push(input.mirrorFilePath);
  }
  for (const filePath of filePaths) {
    try {
      return readRecord(filePath, input.now);
    } catch (error) {
      input.reportError(String(error));
    }
  }
  return emptyRecord();
};

const isSiblingRecordFileName = (name: string, ownName: string): boolean =>
  name !== ownName &&
  /^console-access-token-replacement-record-.+\.json$/.test(name);

const inheritRecordFromSiblingFiles = (input: {
  filePath: string;
  mirrorFilePath?: string;
  currentToken: string;
  now: Date;
  reportInfo: (message: string) => void;
}): ConsoleAccessTokenReplacementRecord | null => {
  const currentTokenSha256 = sha256Hex(input.currentToken);
  const ownName = path.basename(input.filePath);
  let newest: {
    name: string;
    modifiedAt: number;
    record: ConsoleAccessTokenReplacementRecord;
  } | null = null;
  const ownPaths = new Set(
    [input.filePath, input.mirrorFilePath].filter(
      (filePath): filePath is string => filePath !== undefined,
    ),
  );
  const directories = new Set(
    [
      path.dirname(input.filePath),
      input.mirrorFilePath && path.dirname(input.mirrorFilePath),
    ].filter((directory): directory is string => directory !== undefined),
  );
  for (const directory of directories) {
    let names: string[];
    try {
      names = fs.readdirSync(directory);
    } catch {
      continue;
    }
    for (const name of names) {
      const siblingPath = path.join(directory, name);
      if (
        ownPaths.has(siblingPath) ||
        !isSiblingRecordFileName(name, path.basename(input.filePath))
      ) {
        continue;
      }
      try {
        const record = readRecord(siblingPath, input.now);
        if (record.currentTokenSha256 !== currentTokenSha256) {
          continue;
        }
        const modifiedAt = fs.statSync(siblingPath).mtimeMs;
        if (newest === null || modifiedAt > newest.modifiedAt) {
          newest = { name, modifiedAt, record };
        }
      } catch {
        continue;
      }
    }
  }
  if (newest === null) {
    return null;
  }
  input.reportInfo(
    `consoleAccessTokenReplacementRecord: inherited replaced access tokens from ${newest.name} into ${ownName}`,
  );
  return {
    currentTokenSha256,
    replacedTokens: newest.record.replacedTokens,
  };
};

export const loadConsoleAccessTokenReplacementRecordAtStartup = (input: {
  filePath: string;
  mirrorFilePath?: string;
  currentToken: string;
  now: Date;
  reportError: (message: string) => void;
  reportInfo: (message: string) => void;
}): ConsoleAccessTokenReplacementRecord => {
  if (
    !fs.existsSync(input.filePath) &&
    !fs.existsSync(`${input.filePath}.bak`) &&
    (input.mirrorFilePath === undefined || !fs.existsSync(input.mirrorFilePath))
  ) {
    const inherited = inheritRecordFromSiblingFiles(input);
    if (inherited !== null) {
      return inherited;
    }
    input.reportInfo(
      `consoleAccessTokenReplacementRecord: started with an empty record because no record file or backup exists for ${path.basename(input.filePath)}`,
    );
    return emptyRecord();
  }
  return loadConsoleAccessTokenReplacementRecord({
    filePath: input.filePath,
    mirrorFilePath: input.mirrorFilePath,
    now: input.now,
    reportError: input.reportError,
  });
};

export const saveConsoleAccessTokenReplacementRecord = (input: {
  filePath: string;
  mirrorFilePath?: string;
  record: ConsoleAccessTokenReplacementRecord;
  reportError: (message: string) => void;
}): boolean => {
  const content = JSON.stringify({
    currentTokenSha256: input.record.currentTokenSha256,
    replacedTokens: input.record.replacedTokens.map(
      ({ tokenSha256, replacedAt, lastAcceptedAt }) => ({
        tokenSha256,
        replacedAt: replacedAt.toISOString(),
        lastAcceptedAt: lastAcceptedAt?.toISOString() ?? null,
      }),
    ),
  });
  const writeRecordFile = (filePath: string): void => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporaryPath = path.join(
      path.dirname(filePath),
      `.${path.basename(filePath)}.${process.pid}.${Math.random().toString(16).slice(2)}`,
    );
    try {
      fs.writeFileSync(temporaryPath, content, {
        encoding: 'utf8',
        mode: 0o600,
      });
      fs.renameSync(temporaryPath, filePath);
    } finally {
      try {
        fs.unlinkSync(temporaryPath);
      } catch (error) {
        if (fs.existsSync(temporaryPath)) {
          input.reportError(String(error));
        }
      }
    }
  };
  let mainWritten = true;
  try {
    fs.mkdirSync(path.dirname(input.filePath), { recursive: true });
    if (fs.existsSync(input.filePath) && isReadableRecordFile(input.filePath)) {
      try {
        fs.copyFileSync(input.filePath, `${input.filePath}.bak`);
      } catch (error) {
        input.reportError(String(error));
      }
    }
    writeRecordFile(input.filePath);
  } catch (error) {
    input.reportError(String(error));
    mainWritten = false;
  }
  let mirrorWritten = true;
  if (input.mirrorFilePath !== undefined) {
    try {
      writeRecordFile(input.mirrorFilePath);
    } catch (error) {
      input.reportError(String(error));
      mirrorWritten = false;
    }
  }
  return mainWritten && mirrorWritten;
};

const keepLaterLastAcceptedAt = (
  loaded: ConsoleAccessTokenReplacementRecord,
  inMemory: ConsoleAccessTokenReplacementRecord,
): ConsoleAccessTokenReplacementRecord => {
  const inMemoryByToken = new Map(
    inMemory.replacedTokens.map((entry) => [entry.tokenSha256, entry]),
  );
  const loadedTokens = new Set(
    loaded.replacedTokens.map((entry) => entry.tokenSha256),
  );
  const merged = loaded.replacedTokens.map((entry) => {
    const memoryEntry = inMemoryByToken.get(entry.tokenSha256);
    if (
      memoryEntry?.lastAcceptedAt === undefined ||
      (entry.lastAcceptedAt !== undefined &&
        entry.lastAcceptedAt.getTime() >= memoryEntry.lastAcceptedAt.getTime())
    ) {
      return entry;
    }
    return { ...entry, lastAcceptedAt: memoryEntry.lastAcceptedAt };
  });
  const memoryOnly = inMemory.replacedTokens.filter(
    (entry) => !loadedTokens.has(entry.tokenSha256),
  );
  return {
    currentTokenSha256: loaded.currentTokenSha256,
    replacedTokens: [...merged, ...memoryOnly],
  };
};

export type ConsoleAccessTokenReplacementStore = {
  snapshot: () => ConsoleAccessTokenReplacementRecord;
  recordAcceptance: (tokenSha256: string) => void;
};

export const createConsoleAccessTokenReplacementStore = (input: {
  filePath: string;
  mirrorFilePath?: string;
  record: ConsoleAccessTokenReplacementRecord;
  now: () => Date;
  reportError: (message: string) => void;
}): ConsoleAccessTokenReplacementStore => {
  let record = input.record;
  const lastWriteAttemptAtByTokenSha256 = new Map<string, Date>();
  const dropEntriesUnusedForGracePeriod = (now: Date): void => {
    record = {
      ...record,
      replacedTokens: record.replacedTokens.filter((entry) =>
        isWithinGrace(entry, now),
      ),
    };
  };
  return {
    snapshot: () => {
      dropEntriesUnusedForGracePeriod(input.now());
      return record;
    },
    recordAcceptance: (tokenSha256) => {
      const now = input.now();
      dropEntriesUnusedForGracePeriod(now);
      const existing = record.replacedTokens.some(
        (entry) => entry.tokenSha256 === tokenSha256,
      );
      record = {
        ...record,
        replacedTokens: existing
          ? record.replacedTokens.map((entry) =>
              entry.tokenSha256 === tokenSha256
                ? { ...entry, lastAcceptedAt: now }
                : entry,
            )
          : [
              ...record.replacedTokens,
              { tokenSha256, replacedAt: now, lastAcceptedAt: now },
            ],
      };
      const lastWriteAttemptAt =
        lastWriteAttemptAtByTokenSha256.get(tokenSha256);
      if (
        lastWriteAttemptAt !== undefined &&
        now.getTime() - lastWriteAttemptAt.getTime() <
          CONSOLE_ACCESS_TOKEN_RECORD_WRITE_INTERVAL_MS
      ) {
        return;
      }
      lastWriteAttemptAtByTokenSha256.set(tokenSha256, now);
      saveConsoleAccessTokenReplacementRecord({
        filePath: input.filePath,
        mirrorFilePath: input.mirrorFilePath,
        record,
        reportError: input.reportError,
      });
    },
  };
};

export const applyConsoleAccessTokenReplacementRecordAtStartup = (input: {
  filePath: string;
  mirrorFilePath?: string;
  currentToken: string;
  now: Date;
  reportError: (message: string) => void;
  reportInfo?: (message: string) => void;
  revokedTokenSha256s?: readonly string[];
  inMemoryRecord?: ConsoleAccessTokenReplacementRecord;
}): ConsoleAccessTokenReplacementRecord => {
  const loaded = loadConsoleAccessTokenReplacementRecordAtStartup({
    filePath: input.filePath,
    mirrorFilePath: input.mirrorFilePath,
    currentToken: input.currentToken,
    now: input.now,
    reportError: input.reportError,
    reportInfo: input.reportInfo ?? (() => undefined),
  });
  const record = updateConsoleAccessTokenReplacementRecord({
    record:
      input.inMemoryRecord === undefined
        ? loaded
        : keepLaterLastAcceptedAt(loaded, input.inMemoryRecord),
    currentToken: input.currentToken,
    now: input.now,
    revokedTokenSha256s: input.revokedTokenSha256s,
  });
  saveConsoleAccessTokenReplacementRecord({
    filePath: input.filePath,
    mirrorFilePath: input.mirrorFilePath,
    record,
    reportError: input.reportError,
  });
  return record;
};

export const createConsoleAccessTokenReplacementStoreAtStartup = (input: {
  filePath: string;
  mirrorFilePath?: string;
  currentToken: string;
  now: Date;
  clock: () => Date;
  reportError: (message: string) => void;
  reportInfo?: (message: string) => void;
  revokedTokenSha256s?: readonly string[];
}): ConsoleAccessTokenReplacementStore => {
  const record = applyConsoleAccessTokenReplacementRecordAtStartup({
    filePath: input.filePath,
    mirrorFilePath: input.mirrorFilePath,
    currentToken: input.currentToken,
    now: input.now,
    reportError: input.reportError,
    reportInfo: input.reportInfo,
    revokedTokenSha256s: input.revokedTokenSha256s,
  });
  return createConsoleAccessTokenReplacementStore({
    filePath: input.filePath,
    mirrorFilePath: input.mirrorFilePath,
    record,
    now: input.clock,
    reportError: input.reportError,
  });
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

export const defaultConsoleAccessTokenReplacementRecordBackupFilePath =
  (input: {
    env: Record<string, string | undefined>;
    homeDirectory: string;
    configFilePath: string;
    port: number;
  }): string => {
    const configuredDataDirectory = input.env.XDG_DATA_HOME?.trim();
    const dataDirectory =
      configuredDataDirectory ||
      path.join(input.homeDirectory, '.local', 'share');
    return path.join(
      dataDirectory,
      'github-issue-tower-defence-management',
      path.basename(defaultConsoleAccessTokenReplacementRecordFilePath(input)),
    );
  };
