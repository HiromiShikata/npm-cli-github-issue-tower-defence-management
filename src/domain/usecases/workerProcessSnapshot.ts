import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';

export type WorkerProcessListingResult =
  'checkCommandMatched' | 'awLauncherListed' | 'notListed';

export type WorkerProcessSnapshot = {
  findWorker: (issueUrl: string) => Promise<WorkerProcessListingResult>;
};

type LocalPattern = { kind: 'local'; pattern: string };
type RemotePattern = {
  kind: 'remote';
  pattern: string;
  sshArguments: string[];
};
type ProcessPattern = LocalPattern | RemotePattern;

const SAFE_URL = /^[A-Za-z0-9._:/-]+$/;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_PATTERN_CHARACTERS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_ .:/-[]^$*+?()|{}';

const decodePattern = (pattern: string): string | null => {
  const normalized = pattern.replace(/\\\\\$/g, '$');
  let decoded = '';
  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index];
    if (character === '\\') {
      const next = normalized[index + 1];
      if (next !== '"') return null;
      decoded += next;
      index += 1;
    } else {
      decoded += character;
    }
  }
  return decoded;
};

const parseRemoteArguments = (value: string): string[] | null => {
  const tokens = value.trim().split(/\s+/);
  const argumentsList: string[] = [];
  let destination: string | null = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (
      token === '-o' &&
      tokens[index + 1]?.match(/^[A-Za-z][A-Za-z0-9]*=[^\s]+$/)
    ) {
      argumentsList.push(token, tokens[index + 1]);
      index += 1;
    } else if (
      (token === '-p' || token === '-i' || token === '-l') &&
      tokens[index + 1]?.match(/^[^\s]+$/)
    ) {
      argumentsList.push(token, tokens[index + 1]);
      index += 1;
    } else if (!destination && token.match(/^[A-Za-z0-9._:@[\]-]+$/)) {
      destination = token;
      argumentsList.push(token);
    } else {
      return null;
    }
  }
  return destination ? argumentsList : null;
};

const parseTemplate = (
  template: string,
): {
  variableName: string;
  patterns: ProcessPattern[];
} | null => {
  const assignment = template.match(
    /^(?:([A-Za-z_][A-Za-z0-9_]*)="\{URL\}"; )?(.*)$/,
  );
  if (!assignment) return null;
  const variableName = assignment[1] ?? 'URL';
  const alternatives = assignment[2].split(' || ');
  const patterns: ProcessPattern[] = [];
  for (const alternative of alternatives) {
    const local = alternative.match(/^pgrep -fa "(.*)"$/);
    if (local) {
      patterns.push({ kind: 'local', pattern: local[1] });
      continue;
    }
    const remote = alternative.match(/^ssh (.*) "pgrep -fa \\"(.*)\\""$/);
    if (!remote) return null;
    const sshArguments = parseRemoteArguments(remote[1]);
    if (!sshArguments) return null;
    patterns.push({ kind: 'remote', pattern: remote[2], sshArguments });
  }
  if (!patterns.length || !VARIABLE_NAME.test(variableName)) return null;
  return { variableName, patterns };
};

const resolvePattern = (
  pattern: string,
  variableName: string,
  issueUrl: string,
): string | null => {
  if (!pattern.includes('{URL}') && !pattern.includes(`$${variableName}`)) {
    return null;
  }
  const decoded = decodePattern(pattern);
  if (
    !decoded ||
    !Array.from(decoded).every((character) =>
      SAFE_PATTERN_CHARACTERS.includes(character),
    )
  ) {
    return null;
  }
  const resolved = decoded
    .replaceAll('{URL}', issueUrl)
    .replaceAll(`$${variableName}`, issueUrl);
  if (
    resolved.includes('{') ||
    resolved.includes('}') ||
    resolved.includes('\\')
  ) {
    return null;
  }
  try {
    new RegExp(resolved);
  } catch {
    return null;
  }
  return resolved;
};

const matches = (pattern: string, line: string): boolean => {
  try {
    return new RegExp(pattern).test(line);
  } catch {
    return false;
  }
};

export const isAwLauncherAliveForIssue = (
  listing: string,
  issueUrl: string,
): boolean =>
  listing.split('\n').some((line) => {
    const tokens = line.trim().split(/\s+/);
    return tokens.some(
      (token, index) =>
        (token === 'aw' || token.endsWith('/aw')) &&
        tokens[index + 1] === issueUrl,
    );
  });

export const createWorkerProcessSnapshot = (
  preparationProcessCheckCommand: string,
  localCommandRunner: LocalCommandRunner,
): WorkerProcessSnapshot => {
  const parsed = parseTemplate(preparationProcessCheckCommand);
  const listings = new Map<string, Promise<string | null>>();
  const readListing = (
    program: string,
    args: string[],
  ): Promise<string | null> => {
    const key = [program, ...args].join('\u0000');
    const existing = listings.get(key);
    if (existing) return existing;
    const promise = localCommandRunner
      .runCommand(program, args)
      .then(({ stdout, stderr, exitCode }) => {
        if (exitCode !== 0) {
          console.warn(`worker process listing failed: ${stderr.trim()}`);
          return null;
        }
        return stdout;
      })
      .catch((error: unknown) => {
        console.warn(`worker process listing failed: ${String(error)}`);
        return null;
      });
    listings.set(key, promise);
    return promise;
  };

  return {
    findWorker: async (
      issueUrl: string,
    ): Promise<WorkerProcessListingResult> => {
      if (!parsed || !SAFE_URL.test(issueUrl)) return 'notListed';
      const resolvedPatterns = parsed.patterns.map((entry) => ({
        ...entry,
        pattern: resolvePattern(entry.pattern, parsed.variableName, issueUrl),
      }));
      if (resolvedPatterns.some((entry) => entry.pattern === null))
        return 'notListed';
      const localCommand = `sh -c ${preparationProcessCheckCommand.replace(
        '{URL}',
        '$1',
      )} -- ${issueUrl}`;
      const remoteSelfMatches = resolvedPatterns.some(
        (entry) =>
          entry.kind === 'remote' &&
          entry.pattern !== null &&
          matches(entry.pattern, `pgrep -fa "${entry.pattern}"`),
      );
      const localSelfMatches = resolvedPatterns.some(
        (entry) =>
          entry.kind === 'local' &&
          entry.pattern !== null &&
          matches(entry.pattern, localCommand),
      );
      if (localSelfMatches || remoteSelfMatches) return 'notListed';

      const localPatterns = resolvedPatterns.filter(
        (entry): entry is LocalPattern & { pattern: string } =>
          entry.kind === 'local' && entry.pattern !== null,
      );
      const localListing = await readListing('ps', ['-ww', '-eo', 'args=']);
      if (
        localListing !== null &&
        localPatterns.some((entry) =>
          localListing.split('\n').some((line) => matches(entry.pattern, line)),
        )
      ) {
        return 'checkCommandMatched';
      }
      const remotePatterns = resolvedPatterns.filter(
        (entry): entry is RemotePattern & { pattern: string } =>
          entry.kind === 'remote' && entry.pattern !== null,
      );
      for (const entry of remotePatterns) {
        const listing = await readListing('ssh', [
          ...entry.sshArguments,
          'ps -ww -eo args=',
        ]);
        if (
          listing !== null &&
          listing.split('\n').some((line) => matches(entry.pattern, line))
        ) {
          return 'checkCommandMatched';
        }
      }
      if (
        localListing !== null &&
        isAwLauncherAliveForIssue(localListing, issueUrl)
      ) {
        return 'awLauncherListed';
      }
      return 'notListed';
    },
  };
};
