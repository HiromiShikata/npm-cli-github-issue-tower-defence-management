import * as fs from 'fs';
import * as path from 'path';
import {
  ProcessFact,
  ProcessKind,
  SubagentRecord,
  WorkerSubagentSession,
  withOwnedClaudeCounts,
} from '../../domain/usecases/dashboard/CountRunningSubagentsUseCase';

type ReadText = (filePath: string) => string;
type ListFiles = (directoryPath: string) => string[];
type ReadLink = (filePath: string) => string;
type ModifiedTimeMs = (filePath: string) => number;

type MutableSubagentEndEvidence = {
  toolResultIds: Set<string>;
  notificationIds: Set<string>;
};

const TASK_NOTIFICATION_TAG = '<task-notification>';
const NOTIFICATION_ID_PATTERN = /<tool-use-id>([^<]+)<\/tool-use-id>/g;

const parsedRecordOf = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// A tool result is a `tool_result` content block of a message. Any other object
// that happens to hold a `tool_use_id` key (for example a structured tool
// payload) does not end a subagent.
const toolResultIdsOf = (record: Record<string, unknown>): string[] => {
  const message = record.message;
  if (!isRecord(message) || !Array.isArray(message.content)) return [];
  const ids: string[] = [];
  for (const block of message.content) {
    if (
      isRecord(block) &&
      block.type === 'tool_result' &&
      typeof block.tool_use_id === 'string'
    )
      ids.push(block.tool_use_id);
  }
  return ids;
};

// A task notification is a whole message: a record-level `content` string, a
// message `content` string, or a direct `text` block of a message. A tag that
// appears inside a tool output (a `tool_result` block) is quoted text, not a
// notification, so it does not end a subagent.
const notificationTextsOf = (record: Record<string, unknown>): string[] => {
  const texts: string[] = [];
  if (typeof record.content === 'string') texts.push(record.content);
  const message = record.message;
  if (isRecord(message)) {
    if (typeof message.content === 'string') texts.push(message.content);
    else if (Array.isArray(message.content))
      for (const block of message.content)
        if (
          isRecord(block) &&
          block.type === 'text' &&
          typeof block.text === 'string'
        )
          texts.push(block.text);
  }
  return texts.filter((text) => /^\s*<task-notification>/.test(text));
};

const notificationIdsOf = (record: Record<string, unknown>): string[] => {
  const ids: string[] = [];
  for (const text of notificationTextsOf(record))
    for (const match of text.matchAll(NOTIFICATION_ID_PATTERN))
      ids.push(match[1]);
  return ids;
};

const collectEndEvidence = (
  transcript: string,
  evidence: MutableSubagentEndEvidence,
): void => {
  for (const line of transcript.split('\n')) {
    const mayHoldToolResult = line.includes('"tool_use_id"');
    const mayHoldNotification = line.includes(TASK_NOTIFICATION_TAG);
    if (!mayHoldToolResult && !mayHoldNotification) continue;
    const record = parsedRecordOf(line);
    if (!isRecord(record)) continue;
    for (const id of toolResultIdsOf(record)) evidence.toolResultIds.add(id);
    for (const id of notificationIdsOf(record))
      evidence.notificationIds.add(id);
  }
};

const firstTimestampMsOf = (transcript: string): number | null => {
  const newline = transcript.indexOf('\n');
  const firstLine = newline === -1 ? transcript : transcript.slice(0, newline);
  const parsed = parsedRecordOf(firstLine);
  if (!isRecord(parsed)) return null;
  const timestamp = parsed.timestamp;
  if (typeof timestamp !== 'string') return null;
  const timestampMs = Date.parse(timestamp);
  return Number.isNaN(timestampMs) ? null : timestampMs;
};

const basename = (value: string): string => path.basename(value);

const environmentOf = (raw: string): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const entry of raw.split('\0')) {
    const separator = entry.indexOf('=');
    if (separator > 0)
      result[entry.slice(0, separator)] = entry.slice(separator + 1);
  }
  return result;
};

const parentPidOf = (stat: string): number => {
  const close = stat.lastIndexOf(')');
  const fields = stat.slice(close + 2).split(' ');
  const parentPid = Number(fields[1]);
  if (!Number.isInteger(parentPid)) throw new Error('invalid process stat');
  return parentPid;
};

const CLOCK_TICKS_PER_SECOND = 100;

export class ProcRunningSubagentFactsRepository {
  constructor(
    private readonly procDirectory = '/proc',
    private readonly readText: ReadText = (filePath) =>
      fs.readFileSync(filePath, 'utf8'),
    private readonly listFiles: ListFiles = (directoryPath) =>
      fs.readdirSync(directoryPath),
    private readonly readLink: ReadLink = (filePath) =>
      fs.readlinkSync(filePath),
    private readonly modifiedTimeMs: ModifiedTimeMs = (filePath) =>
      fs.statSync(filePath).mtimeMs,
  ) {}

  private startedAtMsOf = (stat: string): number => {
    const close = stat.lastIndexOf(')');
    const startTicks = Number(stat.slice(close + 2).split(' ')[19]);
    const bootTimeMatch = /^btime (\d+)$/m.exec(
      this.readText(path.join(this.procDirectory, 'stat')),
    );
    if (!Number.isInteger(startTicks) || bootTimeMatch === null)
      throw new Error('invalid process start time');
    return (
      Number(bootTimeMatch[1]) * 1000 +
      (startTicks * 1000) / CLOCK_TICKS_PER_SECOND
    );
  };

  private listEntriesOrEmpty = (directory: string): string[] => {
    try {
      return this.listFiles(directory);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      ) {
        return [];
      }
      throw error;
    }
  };

  private readOrNull = (filePath: string): string | null => {
    try {
      return this.readText(filePath);
    } catch {
      return null;
    }
  };

  // Reads one session once; every worker that holds the session shares the result.
  private readSession = (
    projectDirectory: string,
    session: string,
    cache: Map<string, WorkerSubagentSession>,
  ): WorkerSubagentSession => {
    const cacheKey = path.join(projectDirectory, session);
    const cached = cache.get(cacheKey);
    if (cached !== undefined) return cached;
    const subagentsDirectory = path.join(
      projectDirectory,
      session,
      'subagents',
    );
    const subagents: SubagentRecord[] = [];
    const unfinishedAgentIds: string[] = [];
    for (const file of this.listEntriesOrEmpty(subagentsDirectory)) {
      if (!file.endsWith('.meta.json')) continue;
      const parsed: unknown = JSON.parse(
        this.readText(path.join(subagentsDirectory, file)),
      );
      if (!isRecord(parsed))
        throw new Error('subagent metadata is not an object');
      const agentId = file
        .replace(/^(?:subagent|agent)-/, '')
        .replace(/\.meta\.json$/, '');
      const finished = parsed.finished === true;
      subagents.push({
        agentId,
        finished,
        requestShape:
          parsed.requestShape === 'background'
            ? 'background'
            : parsed.requestShape === 'foreground'
              ? 'foreground'
              : null,
        toolUseId:
          typeof parsed.toolUseId === 'string' ? parsed.toolUseId : null,
        parentAgentId:
          typeof parsed.parentAgentId === 'string'
            ? parsed.parentAgentId
            : null,
        startedAtMs: null,
      });
      if (!finished) unfinishedAgentIds.push(agentId);
    }
    const evidence: MutableSubagentEndEvidence = {
      toolResultIds: new Set<string>(),
      notificationIds: new Set<string>(),
    };
    const vanishedAgentIds = new Set<string>();
    if (unfinishedAgentIds.length > 0) {
      const sessionText = this.readOrNull(
        path.join(projectDirectory, `${session}.jsonl`),
      );
      if (sessionText !== null) collectEndEvidence(sessionText, evidence);
    }
    for (const agentId of unfinishedAgentIds) {
      const transcript = this.readOrNull(
        path.join(subagentsDirectory, `agent-${agentId}.jsonl`),
      );
      if (transcript === null) {
        vanishedAgentIds.add(agentId);
        continue;
      }
      collectEndEvidence(transcript, evidence);
      const record = subagents.find((agent) => agent.agentId === agentId);
      if (record !== undefined)
        record.startedAtMs = firstTimestampMsOf(transcript);
    }
    const read: WorkerSubagentSession = {
      sessionId: session,
      subagents: subagents.filter(
        (agent) => !vanishedAgentIds.has(agent.agentId),
      ),
      evidence,
    };
    cache.set(cacheKey, read);
    return read;
  };

  listFacts = (): ProcessFact[] => {
    let processIds: string[];
    try {
      processIds = fs
        .readdirSync(this.procDirectory)
        .filter((value) => /^\d+$/.test(value));
    } catch {
      return [];
    }
    const sessionCache = new Map<string, WorkerSubagentSession>();
    const facts: ProcessFact[] = [];
    for (const processId of processIds) {
      const pid = Number(processId);
      try {
        const directory = path.join(this.procDirectory, processId);
        const stat = this.readText(path.join(directory, 'stat'));
        const ppid = parentPidOf(stat);
        const argv = this.readText(path.join(directory, 'cmdline'))
          .split('\0')
          .filter(Boolean);
        const environment = environmentOf(
          this.readText(path.join(directory, 'environ')),
        );
        const worker =
          basename(argv[0] ?? '') === 'claude' &&
          argv.some(
            (value, index) =>
              value === '-p' &&
              (argv[index + 1] ?? '').startsWith('Take ownership of'),
          ) &&
          environment.CLAUDE_CODE_OAUTH_TOKEN !== undefined;
        const codexNodeLauncher =
          basename(argv[0] ?? '') === 'node' &&
          (argv[1] ?? '').endsWith('/codex') &&
          argv[2] === 'exec';
        const codexNativeLauncher =
          basename(argv[0] ?? '') === 'codex' && argv[1] === 'exec';
        const codex = codexNodeLauncher || codexNativeLauncher;
        const kind: ProcessKind = worker
          ? 'claude-worker'
          : codex
            ? 'codex-launcher'
            : 'other';
        const workerKey = worker ? environment.CLAUDE_CODE_OAUTH_TOKEN : null;
        let sessionIds: string[] = [];
        let unfinishedClaudeSubagentCount: number | null = null;
        let claudeSessions: WorkerSubagentSession[] | undefined;
        let startedAtMs: number | null = null;
        try {
          startedAtMs = this.startedAtMsOf(stat);
        } catch {
          startedAtMs = null;
        }
        if (worker) {
          try {
            const configDirectory =
              environment.CLAUDE_CONFIG_DIR ??
              path.join(environment.HOME ?? '', '.claude');
            if (startedAtMs === null) throw new Error('no start time');
            const workingDirectory = this.readLink(path.join(directory, 'cwd'));
            const projectName = workingDirectory.replace(/[^A-Za-z0-9]/g, '-');
            const projectDirectory = path.join(
              configDirectory,
              'projects',
              projectName,
            );
            const sessions: WorkerSubagentSession[] = [];
            for (const file of this.listEntriesOrEmpty(projectDirectory)) {
              if (!file.endsWith('.jsonl')) continue;
              const session = file.slice(0, -'.jsonl'.length);
              let transcriptModifiedMs: number;
              try {
                transcriptModifiedMs = this.modifiedTimeMs(
                  path.join(projectDirectory, file),
                );
              } catch {
                continue;
              }
              if (transcriptModifiedMs < startedAtMs) continue;
              sessionIds.push(session);
              sessions.push(
                this.readSession(projectDirectory, session, sessionCache),
              );
            }
            claudeSessions = sessions;
            unfinishedClaudeSubagentCount = null;
          } catch {
            claudeSessions = undefined;
            unfinishedClaudeSubagentCount = null;
          }
        } else if (codex) {
          const sessionId = environment.CLAUDE_CODE_SESSION_ID;
          if (sessionId !== undefined && sessionId !== '')
            sessionIds = [sessionId];
        }
        facts.push({
          pid,
          ppid,
          kind,
          workerKey,
          unfinishedClaudeSubagentCount,
          sessionIds,
          startedAtMs,
          ...(claudeSessions === undefined ? {} : { claudeSessions }),
        });
      } catch {
        continue;
      }
    }
    return withOwnedClaudeCounts(facts);
  };
}
