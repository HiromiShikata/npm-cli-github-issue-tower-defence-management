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

const collectLineEvidence = (
  line: string,
  evidence: MutableSubagentEndEvidence,
): void => {
  const mayHoldToolResult = line.includes('"tool_use_id"');
  const mayHoldNotification = line.includes(TASK_NOTIFICATION_TAG);
  if (!mayHoldToolResult && !mayHoldNotification) return;
  const record = parsedRecordOf(line);
  if (!isRecord(record)) return;
  for (const id of toolResultIdsOf(record)) evidence.toolResultIds.add(id);
  for (const id of notificationIdsOf(record)) evidence.notificationIds.add(id);
};

// Evidence is only ever looked up for the tool use ids of the subagents of the
// session. A line that names none of them cannot change the result, so only the
// lines that hold one of those ids are located (by a plain substring search, no
// split into lines) and parsed.
const TAIL_CONTEXT_BYTES = 64 * 1024;
const BACKWARD_CHUNK_BYTES = 1024 * 1024;

const readBytes = (fd: number, start: number, end: number): Buffer => {
  const buffer = Buffer.alloc(Math.max(0, end - start));
  let filled = 0;
  while (filled < buffer.length) {
    const count = fs.readSync(
      fd,
      buffer,
      filled,
      buffer.length - filled,
      start + filled,
    );
    if (count === 0) break;
    filled += count;
  }
  return buffer.subarray(0, filled);
};

// The byte offset of the last occurrence of `needle`, searched from the end of
// the file backwards, or -1. The search reads only as far back as the match.
const lastOffsetOf = (fd: number, size: number, needle: Buffer): number => {
  let end = size;
  while (end > 0) {
    const begin = Math.max(0, end - BACKWARD_CHUNK_BYTES);
    const chunk = readBytes(fd, begin, Math.min(size, end + needle.length - 1));
    const at = chunk.lastIndexOf(needle, end - begin - 1);
    if (at !== -1) return begin + at;
    end = begin;
  }
  return -1;
};

const firstLineOf = (fd: number, size: number): string => {
  let head = Buffer.alloc(0);
  while (head.length < size) {
    const more = readBytes(
      fd,
      head.length,
      Math.min(size, head.length + TAIL_CONTEXT_BYTES),
    );
    if (more.length === 0) break;
    head = Buffer.concat([head, more]);
    const newline = head.indexOf(0x0a);
    if (newline !== -1) return head.subarray(0, newline).toString('utf8');
  }
  return head.toString('utf8');
};

const withOpenFile = <T>(
  filePath: string,
  read: (fd: number, size: number) => T,
): T | null => {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    return read(fd, fs.fstatSync(fd).size);
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
};

// A tool result or a notification for one of `ids` is written after the
// `tool_use` that launched it, so the search starts at the earliest launch. An
// id whose launch is not in this file reads the whole file, which is exact.
// Returns false when the file is missing.
const collectTranscriptEvidence = (
  filePath: string,
  ids: readonly string[],
  evidence: MutableSubagentEndEvidence,
): boolean => {
  if (ids.length === 0) return true;
  const tail = withOpenFile(filePath, (fd, size) => {
    let from = size;
    for (const id of ids) {
      const at = lastOffsetOf(
        fd,
        size,
        Buffer.from(`"id":${JSON.stringify(id)}`, 'utf8'),
      );
      if (at === -1) {
        from = 0;
        break;
      }
      from = Math.min(from, at);
    }
    return readBytes(fd, Math.max(0, from - TAIL_CONTEXT_BYTES), size).toString(
      'utf8',
    );
  });
  if (tail === null) return false;
  collectEndEvidence(tail, evidence, ids);
  return true;
};

const collectEndEvidence = (
  transcript: string,
  evidence: MutableSubagentEndEvidence,
  ids: readonly string[],
): void => {
  const visitedLineStarts = new Set<number>();
  for (const id of ids) {
    if (id === '') continue;
    let at = transcript.indexOf(id);
    while (at !== -1) {
      const start = transcript.lastIndexOf('\n', at) + 1;
      const newline = transcript.indexOf('\n', at);
      const end = newline === -1 ? transcript.length : newline;
      if (!visitedLineStarts.has(start)) {
        visitedLineStarts.add(start);
        collectLineEvidence(transcript.slice(start, end), evidence);
      }
      at = transcript.indexOf(id, end);
    }
  }
};

const firstTimestampMsOf = (firstLine: string): number | null => {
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
    const unfinishedToolUseIdsOf = (parentAgentId: string | null): string[] =>
      subagents
        .filter(
          (agent) => agent.parentAgentId === parentAgentId && !agent.finished,
        )
        .map((agent) => agent.toolUseId)
        .filter((id): id is string => id !== null && id !== '');
    collectTranscriptEvidence(
      path.join(projectDirectory, `${session}.jsonl`),
      unfinishedToolUseIdsOf(null),
      evidence,
    );
    for (const agentId of unfinishedAgentIds) {
      const transcriptPath = path.join(
        subagentsDirectory,
        `agent-${agentId}.jsonl`,
      );
      const firstLine = withOpenFile(transcriptPath, firstLineOf);
      if (firstLine === null) {
        vanishedAgentIds.add(agentId);
        continue;
      }
      const record = subagents.find((agent) => agent.agentId === agentId);
      if (record !== undefined)
        record.startedAtMs = firstTimestampMsOf(firstLine);
      collectTranscriptEvidence(
        transcriptPath,
        unfinishedToolUseIdsOf(agentId),
        evidence,
      );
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
