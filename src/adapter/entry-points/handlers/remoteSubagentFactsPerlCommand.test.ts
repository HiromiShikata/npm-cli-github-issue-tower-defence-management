import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  parseRemoteSubagentFactsOutput,
  REMOTE_SUBAGENT_FACTS_COMMAND,
  REMOTE_SUBAGENT_FACTS_PERL_MISSING_MARKER,
} from './remoteMachineStatusWriter';

const BTIME_SECONDS = 1000;
const PROJECT_DIRECTORY = '-demo';
const CWD = '/demo';
const SESSION = 'session-one';
const ISSUE_A = 'https://github.com/example-org/example-repo/issues/301';
const ISSUE_B = 'https://github.com/example-org/example-repo/issues/302';

type SubagentFixture = {
  id: string;
  startedAtSeconds: number;
  meta?: Record<string, unknown> | string;
  transcript?: string | null;
  transcriptModifiedAtSeconds?: number;
};

type SessionFixture = {
  id: string;
  modifiedAtSeconds?: number;
  records?: string[];
  subagents?: SubagentFixture[];
};

type ProcessFixture = {
  pid: number;
  ppid: number;
  argv: string[];
  startedAtSeconds: number;
  environ?: string[] | null;
  cwd?: boolean;
  stat?: boolean;
};

type Fixture = {
  processes: ProcessFixture[];
  sessions?: SessionFixture[];
};

type Parsed = ReturnType<typeof parseRemoteSubagentFactsOutput>;

const isoOf = (seconds: number): string =>
  new Date(seconds * 1000).toISOString();

const workerOf = (
  pid: number,
  ppid: number,
  issueUrl: string,
  startedAtSeconds: number,
): ProcessFixture => ({
  pid,
  ppid,
  argv: ['claude', '-p', `Take ownership of ${issueUrl}`],
  startedAtSeconds,
});

const codexOf = (
  pid: number,
  ppid: number,
  startedAtSeconds: number,
): ProcessFixture => ({
  pid,
  ppid,
  argv: ['node', '/opt/codex', 'exec'],
  startedAtSeconds,
  environ: [`CLAUDE_CODE_SESSION_ID=${SESSION}`],
});

const setModifiedTime = (file: string, seconds: number): void => {
  fs.utimesSync(file, seconds, seconds);
};

const writeSession = (
  configDirectory: string,
  session: SessionFixture,
): void => {
  const project = path.join(configDirectory, 'projects', PROJECT_DIRECTORY);
  fs.mkdirSync(project, { recursive: true });
  const jsonl = path.join(project, `${session.id}.jsonl`);
  fs.writeFileSync(jsonl, `${(session.records ?? ['{}']).join('\n')}\n`);
  if (session.modifiedAtSeconds !== undefined)
    setModifiedTime(jsonl, session.modifiedAtSeconds);
  const subagents = path.join(project, session.id, 'subagents');
  for (const subagent of session.subagents ?? []) {
    fs.mkdirSync(subagents, { recursive: true });
    const meta = subagent.meta ?? {
      finished: false,
      requestShape: 'foreground',
      toolUseId: `tool-${subagent.id}`,
    };
    fs.writeFileSync(
      path.join(subagents, `agent-${subagent.id}.meta.json`),
      typeof meta === 'string' ? meta : JSON.stringify(meta),
    );
    if (subagent.transcript === null) continue;
    const transcript = path.join(subagents, `agent-${subagent.id}.jsonl`);
    fs.writeFileSync(
      transcript,
      subagent.transcript ??
        `${JSON.stringify({ timestamp: isoOf(subagent.startedAtSeconds) })}\n`,
    );
    if (subagent.transcriptModifiedAtSeconds !== undefined)
      setModifiedTime(transcript, subagent.transcriptModifiedAtSeconds);
  }
};

const writeProcess = (
  procDirectory: string,
  configDirectory: string,
  proc: ProcessFixture,
): void => {
  const directory = path.join(procDirectory, String(proc.pid));
  fs.mkdirSync(directory, { recursive: true });
  if (proc.stat !== false) {
    const ticks = (proc.startedAtSeconds - BTIME_SECONDS) * 100;
    fs.writeFileSync(
      path.join(directory, 'stat'),
      `${proc.pid} (proc) S ${proc.ppid} ${Array(17).fill('0').join(' ')} ${ticks}\n`,
    );
  }
  fs.writeFileSync(
    path.join(directory, 'cmdline'),
    Buffer.from(proc.argv.map((argument) => `${argument}\0`).join('')),
  );
  const environ =
    proc.environ === undefined
      ? [`CLAUDE_CONFIG_DIR=${configDirectory}`]
      : proc.environ;
  if (environ !== null)
    fs.writeFileSync(
      path.join(directory, 'environ'),
      Buffer.from(environ.map((entry) => `${entry}\0`).join('')),
    );
  if (proc.cwd !== false) fs.symlinkSync(CWD, path.join(directory, 'cwd'));
};

const runFixture = (
  fixture: Fixture,
): { output: string; lines: string[]; parsed: Parsed } => {
  const procDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'tdpm-remote-proc-'),
  );
  const configDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'tdpm-remote-config-'),
  );
  try {
    fs.writeFileSync(
      path.join(procDirectory, 'stat'),
      `cpu 0 0 0 0\nbtime ${BTIME_SECONDS}\n`,
    );
    for (const session of fixture.sessions ?? [])
      writeSession(configDirectory, session);
    for (const proc of fixture.processes)
      writeProcess(procDirectory, configDirectory, proc);
    const output = execFileSync('sh', ['-c', REMOTE_SUBAGENT_FACTS_COMMAND], {
      env: { ...process.env, TDPM_PROC_DIR: procDirectory },
      encoding: 'utf8',
    });
    return {
      output,
      lines: output.split('\n').filter((line) => line !== ''),
      parsed: parseRemoteSubagentFactsOutput(output),
    };
  } finally {
    fs.rmSync(procDirectory, { recursive: true, force: true });
    fs.rmSync(configDirectory, { recursive: true, force: true });
  }
};

const claudeOf = (parsed: Parsed, issueUrl: string): number | undefined =>
  parsed.subagentCounts.claudeByIssueUrl[issueUrl];

const codexCountOf = (parsed: Parsed, issueUrl: string): number | undefined =>
  parsed.subagentCounts.codexByIssueUrl[issueUrl];

const base64Of = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64');

describe('REMOTE_SUBAGENT_FACTS_COMMAND over fixture process trees', () => {
  it('prints the worker start, its session, and each unfinished subagent with its first timestamp', () => {
    const { lines, parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1000)],
      sessions: [
        { id: SESSION, subagents: [{ id: 'a1', startedAtSeconds: 1002 }] },
      ],
    });
    expect(lines).toContain(`10\t1\tclaude-worker\t${ISSUE_A}\t-`);
    expect(lines).toContain('10\tstarted\t1000000');
    expect(lines).toContain(`10\tsession\t${SESSION}`);
    const subagentLine = lines.find((line) =>
      line.startsWith('10\tsubagent\t'),
    );
    expect(subagentLine?.endsWith(`\t${isoOf(1002)}\t1`)).toBe(true);
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
  });

  it('ends a foreground subagent on a tool result and a background subagent only on its notification', () => {
    const { parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1000)],
      sessions: [
        {
          id: SESSION,
          records: [
            '{"message":{"content":[{"type":"tool_result","tool_use_id":"tool-fg"}]}}',
            '{"message":{"content":[{"type":"tool_result","tool_use_id":"tool-bgo"}]}}',
            '{"message":{"content":"<task-notification><tool-use-id>tool-bgn</tool-use-id></task-notification>"}}',
          ],
          subagents: [
            {
              id: 'fg',
              startedAtSeconds: 1001,
              meta: {
                finished: false,
                requestShape: 'foreground',
                toolUseId: 'tool-fg',
              },
            },
            {
              id: 'bgn',
              startedAtSeconds: 1001,
              meta: {
                finished: false,
                requestShape: 'background',
                toolUseId: 'tool-bgn',
              },
            },
            {
              id: 'bgo',
              startedAtSeconds: 1001,
              meta: {
                finished: false,
                requestShape: 'background',
                toolUseId: 'tool-bgo',
              },
            },
          ],
        },
      ],
    });
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
  });

  it('does not end a subagent on a tool_use_id that is not inside a tool_result block', () => {
    const { parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1000)],
      sessions: [
        {
          id: SESSION,
          records: [
            '{"type":"assistant","note":"\\"tool_use_id\\":\\"tool-text\\""}',
            '{"type":"user","data":{"tool_use_id":"tool-text"}}',
          ],
          subagents: [
            {
              id: 'text',
              startedAtSeconds: 1001,
              meta: {
                finished: false,
                requestShape: 'foreground',
                toolUseId: 'tool-text',
              },
            },
          ],
        },
      ],
    });
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
  });

  it('does not end a background subagent on a task notification quoted inside a tool output', () => {
    const { parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1000)],
      sessions: [
        {
          id: SESSION,
          records: [
            '{"message":{"content":[{"type":"tool_result","tool_use_id":"tool-read","content":"<task-notification><tool-use-id>tool-bg</tool-use-id></task-notification>"}]}}',
          ],
          subagents: [
            {
              id: 'bg',
              startedAtSeconds: 1001,
              meta: {
                finished: false,
                requestShape: 'background',
                toolUseId: 'tool-bg',
              },
            },
          ],
        },
      ],
    });
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
  });

  it('ends a background subagent on a task notification written as a record-level content string', () => {
    const { parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1000)],
      sessions: [
        {
          id: SESSION,
          records: [
            '{"type":"queue-operation","content":"<task-notification>\\n<tool-use-id>tool-bgq</tool-use-id>\\n</task-notification>"}',
          ],
          subagents: [
            {
              id: 'bgq',
              startedAtSeconds: 1001,
              meta: {
                finished: false,
                requestShape: 'background',
                toolUseId: 'tool-bgq',
              },
            },
            {
              id: 'bgo',
              startedAtSeconds: 1001,
              meta: {
                finished: false,
                requestShape: 'background',
                toolUseId: 'tool-bgo',
              },
            },
          ],
        },
      ],
    });
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
  });

  it('ends a nested subagent whose tool result is in its running parent transcript', () => {
    const parentTranscript = [
      JSON.stringify({ timestamp: isoOf(1001) }),
      JSON.stringify({
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'tool-child' }],
        },
      }),
    ].join('\n');
    const { parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1000)],
      sessions: [
        {
          id: SESSION,
          subagents: [
            {
              id: 'parent',
              startedAtSeconds: 1001,
              meta: {
                finished: false,
                requestShape: 'foreground',
                toolUseId: 'tool-parent',
              },
              transcript: `${parentTranscript}\n`,
            },
            {
              id: 'child',
              startedAtSeconds: 1002,
              meta: {
                finished: false,
                requestShape: 'foreground',
                toolUseId: 'tool-child',
                parentAgentId: 'parent',
              },
            },
          ],
        },
      ],
    });
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
  });

  it('counts a session shared by two workers once, for the worker started most recently before the subagent', () => {
    const { parsed } = runFixture({
      processes: [
        workerOf(10, 1, ISSUE_A, 1000),
        workerOf(20, 1, ISSUE_B, 1005),
      ],
      sessions: [
        {
          id: SESSION,
          subagents: [
            { id: 'early', startedAtSeconds: 1002 },
            { id: 'late', startedAtSeconds: 1007 },
          ],
        },
      ],
    });
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
    expect(claudeOf(parsed, ISSUE_B)).toBe(1);
  });

  it('attributes a re-parented Codex run to the worker started most recently before it, and skips a child run', () => {
    const { parsed } = runFixture({
      processes: [
        workerOf(10, 1, ISSUE_A, 1000),
        workerOf(20, 1, ISSUE_B, 1005),
        codexOf(40, 1, 1003),
        codexOf(41, 1, 1010),
        codexOf(42, 41, 1011),
        codexOf(43, 10, 1001),
      ],
      sessions: [{ id: SESSION }],
    });
    expect(codexCountOf(parsed, ISSUE_A)).toBe(2);
    expect(codexCountOf(parsed, ISSUE_B)).toBe(1);
  });

  it('skips a session whose transcript was last written before the worker started', () => {
    const { lines, parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1000)],
      sessions: [
        {
          id: 'old-session',
          modifiedAtSeconds: 500,
          subagents: [{ id: 'old', startedAtSeconds: 1002 }],
        },
      ],
    });
    expect(lines.some((line) => line.includes('old-session'))).toBe(false);
    expect(claudeOf(parsed, ISSUE_A)).toBe(0);
  });

  it('drops an unfinished subagent whose transcript is gone and still counts one whose transcript is old', () => {
    const { lines, parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1000)],
      sessions: [
        {
          id: SESSION,
          subagents: [
            { id: 'gone', startedAtSeconds: 1002, transcript: null },
            {
              id: 'old',
              startedAtSeconds: 1002,
              transcriptModifiedAtSeconds: 1,
            },
          ],
        },
      ],
    });
    expect(
      lines.some(
        (line) =>
          line.startsWith('10\tsubagent\t') &&
          line.includes('\tgone\t') &&
          line.endsWith('\t-\t0'),
      ),
    ).toBe(true);
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
  });

  it('ends a subagent that started before its worker, as a resumed session does', () => {
    const { parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1005)],
      sessions: [
        { id: SESSION, subagents: [{ id: 'resumed', startedAtSeconds: 1001 }] },
      ],
    });
    expect(claudeOf(parsed, ISSUE_A)).toBe(0);
  });

  it('never counts a finished subagent and prints it without a timestamp', () => {
    const { lines, parsed } = runFixture({
      processes: [workerOf(10, 1, ISSUE_A, 1000)],
      sessions: [
        {
          id: SESSION,
          subagents: [
            { id: 'done', startedAtSeconds: 1001, meta: { finished: true } },
            { id: 'open', startedAtSeconds: 1001 },
          ],
        },
      ],
    });
    expect(
      lines.some((line) =>
        /^10\tsubagent\tsession-one\tdone\t\S+\t-\t-$/.test(line),
      ),
    ).toBe(true);
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
  });

  it('reports the worker unreadable when its subagent metadata is malformed or not an object', () => {
    for (const meta of ['{garbage}', '[]']) {
      const { lines, parsed } = runFixture({
        processes: [workerOf(10, 1, ISSUE_A, 1000)],
        sessions: [
          {
            id: SESSION,
            subagents: [{ id: 'broken', startedAtSeconds: 1002, meta }],
          },
        ],
      });
      expect(lines).toContain('10\tunreadable');
      expect(parsed.unreadableWorkerPids).toEqual([10]);
      expect(parsed.unmeasuredIssueUrls).toEqual([ISSUE_A]);
      expect(claudeOf(parsed, ISSUE_A)).toBeUndefined();
    }
  });

  it('reports the worker unreadable when its environ or cwd cannot be read', () => {
    const noEnviron = runFixture({
      processes: [{ ...workerOf(10, 1, ISSUE_A, 1000), environ: null }],
    });
    expect(noEnviron.lines).toContain('10\tunreadable');
    expect(noEnviron.parsed.unmeasuredIssueUrls).toEqual([ISSUE_A]);
    const noCwd = runFixture({
      processes: [{ ...workerOf(10, 1, ISSUE_A, 1000), cwd: false }],
    });
    expect(noCwd.lines).toContain('10\tunreadable');
    expect(noCwd.parsed.unmeasuredIssueUrls).toEqual([ISSUE_A]);
  });

  it('skips a process whose stat file is missing', () => {
    const { lines } = runFixture({
      processes: [{ ...workerOf(10, 1, ISSUE_A, 1000), stat: false }],
    });
    expect(lines.some((line) => line.startsWith('10\t'))).toBe(false);
  });

  it('prints the Codex launcher with its start and its session id', () => {
    const { lines, parsed } = runFixture({
      processes: [codexOf(11, 10, 1003)],
    });
    expect(lines).toContain('11\t10\tcodex-launcher\t-\t-');
    expect(lines).toContain('11\tstarted\t1003000');
    expect(lines).toContain(`11\tsession\t${SESSION}`);
    expect(parsed.subagentCounts.codexByIssueUrl).toEqual({});
  });

  it('prints only the perl-missing marker when perl is not on PATH', () => {
    const output = execFileSync(
      '/bin/sh',
      ['-c', REMOTE_SUBAGENT_FACTS_COMMAND],
      {
        env: { PATH: '' },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    expect(output).toBe(`${REMOTE_SUBAGENT_FACTS_PERL_MISSING_MARKER}\n`);
  });
});

describe('parseRemoteSubagentFactsOutput legacy format', () => {
  it('still counts unfinished metadata from the meta rows of the previous output format', () => {
    const output = [
      `10\t1\tclaude-worker\t${ISSUE_A}\t-`,
      `10\tmeta\t${base64Of({ finished: false })}`,
      `10\tmeta\t${base64Of({ finished: true })}`,
      '11\t10\tcodex-launcher\t-\t-',
      `20\t1\tclaude-worker\t${ISSUE_B}\t-`,
      '20\tmeta\t!',
      '',
    ].join('\n');
    const parsed = parseRemoteSubagentFactsOutput(output);
    expect(claudeOf(parsed, ISSUE_A)).toBe(1);
    expect(codexCountOf(parsed, ISSUE_A)).toBe(1);
    expect(parsed.unmeasuredIssueUrls).toEqual([ISSUE_B]);
  });

  it('rejects output that names a process which no row declared', () => {
    expect(() =>
      parseRemoteSubagentFactsOutput(`10\tsession\t${SESSION}\n`),
    ).toThrow('remote subagent facts are malformed');
  });
});
