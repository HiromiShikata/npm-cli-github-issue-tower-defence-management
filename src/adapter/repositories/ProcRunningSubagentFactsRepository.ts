import * as fs from 'fs';
import * as path from 'path';
import {
  ProcessFact,
  ProcessKind,
  SubagentRecord,
  countUnfinishedSubagents,
} from '../../domain/usecases/dashboard/CountRunningSubagentsUseCase';

type ReadText = (filePath: string) => string;
type ListFiles = (directoryPath: string) => string[];
type ReadLink = (filePath: string) => string;
type ModifiedTimeMs = (filePath: string) => number;

type MutableSubagentEndEvidence = {
  toolResultIds: Set<string>;
  notificationIds: Set<string>;
};

const TOOL_RESULT_ID_PATTERN = /"tool_use_id":"([^"]+)"/g;
const NOTIFICATION_ID_PATTERN = /<tool-use-id>([^<]+)<\/tool-use-id>/g;

const collectEndEvidence = (
  transcript: string,
  evidence: MutableSubagentEndEvidence,
): void => {
  for (const line of transcript.split('\n')) {
    if (line.includes('"tool_use_id"'))
      for (const match of line.matchAll(TOOL_RESULT_ID_PATTERN))
        evidence.toolResultIds.add(match[1]);
    if (line.includes('<task-notification>'))
      for (const match of line.matchAll(NOTIFICATION_ID_PATTERN))
        evidence.notificationIds.add(match[1]);
  }
};

const firstTimestampMsOf = (transcript: string): number | null => {
  const newline = transcript.indexOf('\n');
  const firstLine = newline === -1 ? transcript : transcript.slice(0, newline);
  try {
    const parsed: unknown = JSON.parse(firstLine);
    if (parsed === null || typeof parsed !== 'object') return null;
    const timestamp = (parsed as Record<string, unknown>).timestamp;
    if (typeof timestamp !== 'string') return null;
    const timestampMs = Date.parse(timestamp);
    return Number.isNaN(timestampMs) ? null : timestampMs;
  } catch {
    return null;
  }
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

  private countSessionSubagents = (
    projectDirectory: string,
    session: string,
    workerStartedAtMs: number,
  ): number => {
    const subagentsDirectory = path.join(projectDirectory, session, 'subagents');
    const subagents: SubagentRecord[] = [];
    const unfinishedAgentIds: string[] = [];
    for (const file of this.listEntriesOrEmpty(subagentsDirectory)) {
      if (!file.endsWith('.meta.json')) continue;
      const parsed: unknown = JSON.parse(
        this.readText(path.join(subagentsDirectory, file)),
      );
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('subagent metadata is not an object');
      const fields = parsed as Record<string, unknown>;
      const agentId = file
        .replace(/^(?:subagent|agent)-/, '')
        .replace(/\.meta\.json$/, '');
      const finished = fields.finished === true;
      subagents.push({
        agentId,
        finished,
        requestShape:
          fields.requestShape === 'background'
            ? 'background'
            : fields.requestShape === 'foreground'
              ? 'foreground'
              : null,
        toolUseId:
          typeof fields.toolUseId === 'string' ? fields.toolUseId : null,
        parentAgentId:
          typeof fields.parentAgentId === 'string'
            ? fields.parentAgentId
            : null,
        startedAtMs: null,
      });
      if (!finished) unfinishedAgentIds.push(agentId);
    }
    const evidence: MutableSubagentEndEvidence = {
      toolResultIds: new Set<string>(),
      notificationIds: new Set<string>(),
    };
    const sessionText = this.readOrNull(
      path.join(projectDirectory, `${session}.jsonl`),
    );
    if (sessionText !== null) collectEndEvidence(sessionText, evidence);
    const vanishedAgentIds = new Set<string>();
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
    return countUnfinishedSubagents(
      subagents.filter((agent) => !vanishedAgentIds.has(agent.agentId)),
      evidence,
      workerStartedAtMs,
    );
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
        if (worker) {
          try {
            const configDirectory =
              environment.CLAUDE_CONFIG_DIR ??
              path.join(environment.HOME ?? '', '.claude');
            const startedAtMs = this.startedAtMsOf(stat);
            const workingDirectory = this.readLink(path.join(directory, 'cwd'));
            const projectName = workingDirectory.replace(/[^A-Za-z0-9]/g, '-');
            const projectDirectory = path.join(
              configDirectory,
              'projects',
              projectName,
            );
            let count = 0;
            for (const session of this.listEntriesOrEmpty(projectDirectory)) {
              let transcriptModifiedMs: number;
              try {
                transcriptModifiedMs = this.modifiedTimeMs(
                  path.join(projectDirectory, `${session}.jsonl`),
                );
              } catch {
                continue;
              }
              if (transcriptModifiedMs < startedAtMs) continue;
              sessionIds.push(session);
              count += this.countSessionSubagents(
                projectDirectory,
                session,
                startedAtMs,
              );
            }
            unfinishedClaudeSubagentCount = count;
          } catch {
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
        });
      } catch {
        continue;
      }
    }
    return facts;
  };
}
