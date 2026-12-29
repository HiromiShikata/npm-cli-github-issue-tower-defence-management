import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';

export type WorkerProcessListingResult =
  | 'checkCommandMatched'
  | 'awLauncherListed'
  | 'notListed'
  | 'notEmulated';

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
type CompiledPattern = ProcessPattern & {
  pattern: string;
  regularExpression: RegExp;
};

const SAFE_URL = /^[A-Za-z0-9._:/-]+$/;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_PATTERN_CHARACTERS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_ .:/-[]^$*+?()|{}';

const unescapeDoubleQuotedShellLevel = (
  pattern: string,
  variableName: string,
  issueUrl: string,
): string | null => {
  let unescaped = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '`') return null;
    if (character === '$') {
      const next = pattern[index + 1];
      if (next === '(') return null;
      if (next === '{') {
        unescaped += character;
        continue;
      }
      if (next && /[A-Za-z_]/.test(next)) {
        let end = index + 2;
        while (end < pattern.length && /[A-Za-z0-9_]/.test(pattern[end])) {
          end += 1;
        }
        const name = pattern.slice(index + 1, end);
        if (name !== variableName) return null;
        unescaped += issueUrl;
        index = end - 1;
        continue;
      }
      unescaped += character;
      continue;
    }
    if (character === '\\') {
      const next = pattern[index + 1];
      if (next === '"' || next === '\\' || next === '$' || next === '`') {
        unescaped += next;
        index += 1;
        continue;
      }
    }
    unescaped += character;
  }
  return unescaped;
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
  shellLevels: number,
): string | null => {
  if (!pattern.includes('{URL}') && !pattern.includes(`$${variableName}`)) {
    return null;
  }
  let decoded = pattern.replaceAll('{URL}', issueUrl);
  for (let level = 0; level < shellLevels; level += 1) {
    decoded =
      unescapeDoubleQuotedShellLevel(decoded, variableName, issueUrl) ?? '';
  }
  if (
    decoded.includes('\\') ||
    decoded.includes('{') ||
    decoded.includes('}')
  ) {
    return null;
  }
  if (
    !decoded ||
    !Array.from(decoded).every((character) =>
      SAFE_PATTERN_CHARACTERS.includes(character),
    )
  ) {
    return null;
  }
  const resolved = decoded;
  try {
    new RegExp(resolved);
  } catch {
    return null;
  }
  return resolved;
};

export const isAwLauncherListed = (
  listingLines: readonly string[],
  issueUrl: string,
): boolean =>
  listingLines.some((line) => {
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
  const listings = new Map<string, Promise<string[] | null>>();
  const readListing = (
    program: string,
    args: string[],
  ): Promise<string[] | null> => {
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
        return stdout.split('\n');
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
      if (!parsed || !SAFE_URL.test(issueUrl)) return 'notEmulated';
      const compiledPatterns = parsed.patterns.map((entry) => {
        const pattern = resolvePattern(
          entry.pattern,
          parsed.variableName,
          issueUrl,
          entry.kind === 'remote' ? 2 : 1,
        );
        if (pattern === null) return null;
        try {
          return { ...entry, pattern, regularExpression: new RegExp(pattern) };
        } catch {
          return null;
        }
      });
      if (compiledPatterns.some((entry) => entry === null)) return 'notEmulated';
      const usablePatterns = compiledPatterns.filter(
        (entry): entry is CompiledPattern => entry !== null,
      );
      const localCommand = `sh -c ${preparationProcessCheckCommand.replace(
        '{URL}',
        '$1',
      )} -- ${issueUrl}`;
      const remoteSelfMatches = usablePatterns.some(
        (entry) =>
          entry.kind === 'remote' &&
          entry.regularExpression.test(`pgrep -fa "${entry.pattern}"`),
      );
      const localSelfMatches = usablePatterns.some(
        (entry) =>
          entry.kind === 'local' && entry.regularExpression.test(localCommand),
      );
      if (localSelfMatches || remoteSelfMatches) return 'notEmulated';

      const localListing = await readListing('ps', ['-ww', '-eo', 'args=']);
      if (localListing === null) return 'notEmulated';
      const compiledLocalPatterns = usablePatterns.filter(
        (entry): entry is LocalPattern & CompiledPattern =>
          entry.kind === 'local',
      );
      if (
        compiledLocalPatterns.some((entry) =>
          localListing.some((line) => entry.regularExpression.test(line)),
        )
      ) {
        return 'checkCommandMatched';
      }
      const remotePatterns = usablePatterns.filter(
        (entry): entry is RemotePattern & CompiledPattern =>
          entry.kind === 'remote',
      );
      for (const entry of remotePatterns) {
        const listing = await readListing('ssh', [
          ...entry.sshArguments,
          'ps -ww -eo args=',
        ]);
        if (listing !== null) {
          if (listing.some((line) => entry.regularExpression.test(line))) {
            return 'checkCommandMatched';
          }
        } else {
          return 'notEmulated';
        }
      }
      if (isAwLauncherListed(localListing, issueUrl)) {
        return 'awLauncherListed';
      }
      return 'notListed';
    },
  };
};
