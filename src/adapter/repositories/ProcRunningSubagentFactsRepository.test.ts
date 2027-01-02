import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProcRunningSubagentFactsRepository } from './ProcRunningSubagentFactsRepository';

const WORKING_DIRECTORY = '/demo';
const PROJECT_DIRECTORY_NAME = '-demo';

const writeProcess = (
  root: string,
  pid: number,
  ppid: number,
  argv: string[],
  environment: Record<string, string | undefined>,
): void => {
  const directory = path.join(root, String(pid));
  fs.mkdirSync(directory, { recursive: true });
  if (!fs.existsSync(path.join(root, 'stat')))
    fs.writeFileSync(path.join(root, 'stat'), 'cpu 0 0 0 0\nbtime 1000\n');
  fs.writeFileSync(
    path.join(directory, 'stat'),
    `${pid} (process) S ${ppid} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0`,
  );
  fs.writeFileSync(
    path.join(directory, 'cmdline'),
    Buffer.from(`${argv.join('\0')}\0`),
  );
  fs.writeFileSync(
    path.join(directory, 'environ'),
    Buffer.from(
      `${Object.entries(environment)
        .map(([key, value]) => `${key}=${value}`)
        .join('\0')}\0`,
    ),
  );
  fs.symlinkSync(WORKING_DIRECTORY, path.join(directory, 'cwd'));
};

const writeSession = (
  configDirectory: string,
  session: string,
  metadata: Record<string, unknown>[],
  transcriptModifiedMs = Date.now(),
): string => {
  const projectDirectory = path.join(
    configDirectory,
    'projects',
    PROJECT_DIRECTORY_NAME,
  );
  const subagentsDirectory = path.join(projectDirectory, session, 'subagents');
  fs.mkdirSync(subagentsDirectory, { recursive: true });
  const sessionTranscript = path.join(projectDirectory, `${session}.jsonl`);
  fs.writeFileSync(sessionTranscript, '{}\n');
  fs.utimesSync(
    sessionTranscript,
    transcriptModifiedMs / 1000,
    transcriptModifiedMs / 1000,
  );
  metadata.forEach((entry, index) => {
    fs.writeFileSync(
      path.join(subagentsDirectory, `subagent-${index}.meta.json`),
      JSON.stringify(entry),
    );
    const subagentTranscript = path.join(
      subagentsDirectory,
      `agent-${index}.jsonl`,
    );
    fs.writeFileSync(subagentTranscript, '{}\n');
    fs.utimesSync(
      subagentTranscript,
      transcriptModifiedMs / 1000,
      transcriptModifiedMs / 1000,
    );
  });
  return subagentsDirectory;
};

describe('ProcRunningSubagentFactsRepository', () => {
  it.each([
    {
      name: 'detects a worker and keys it by its raw token',
      argv: ['claude', '-p', 'Take ownership of issue'],
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha', HOME: '/home/test' },
      kind: 'claude-worker',
    },
    {
      name: 'does not classify a Claude process without the worker prompt',
      argv: ['claude', '-p', 'other prompt'],
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha' },
      kind: 'other',
    },
    {
      name: 'does not classify a worker without a token',
      argv: ['claude', '-p', 'Take ownership of issue'],
      env: { HOME: '/home/test' },
      kind: 'other',
    },
    {
      name: 'detects a Codex launcher',
      argv: ['node', '/opt/codex', 'exec'],
      env: {},
      kind: 'codex-launcher',
    },
    {
      name: 'detects a Codex launcher running as the native binary',
      argv: [
        '/usr/local/lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex',
        'exec',
        '-m',
        'gpt-6-luna',
        '--effort',
        'medium',
        '--dangerously-bypass-approvals-and-sandbox',
        '-',
      ],
      env: {},
      kind: 'codex-launcher',
    },
    {
      name: 'does not classify a codex process that is not exec',
      argv: ['/usr/local/bin/codex', 'login'],
      env: {},
      kind: 'other',
    },
  ])('$name', ({ argv, env, kind }) => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      writeProcess(procDirectory, 10, 1, argv, env);
      const facts = new ProcRunningSubagentFactsRepository(
        procDirectory,
      ).listFacts();
      expect(facts[0].kind).toBe(kind);
      expect(facts[0]).not.toHaveProperty('token', 'token-alpha');
      if (kind === 'claude-worker') {
        expect(facts[0].workerKey).toBe('token-alpha');
        expect(facts[0].workerKey).not.toMatch(/^[0-9a-f]{64}$/);
      }
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('counts unfinished metadata and returns null for unreadable metadata', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      const configDirectory = path.join(procDirectory, 'config');
      writeProcess(
        procDirectory,
        10,
        1,
        ['claude', '-p', 'Take ownership of issue'],
        {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
          CLAUDE_CONFIG_DIR: configDirectory,
        },
      );
      const subagentsDirectory = writeSession(configDirectory, 'session', [
        { finished: true },
        { finished: false },
      ]);
      const facts = new ProcRunningSubagentFactsRepository(
        procDirectory,
      ).listFacts();
      expect(facts[0].unfinishedClaudeSubagentCount).toBe(1);
      fs.writeFileSync(
        path.join(subagentsDirectory, 'broken.meta.json'),
        '{not json',
      );
      expect(
        new ProcRunningSubagentFactsRepository(procDirectory).listFacts()[0]
          .unfinishedClaudeSubagentCount,
      ).toBeNull();
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('does not count a subagent whose metadata says finished', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      const configDirectory = path.join(procDirectory, 'config');
      writeProcess(
        procDirectory,
        10,
        1,
        ['claude', '-p', 'Take ownership of issue'],
        {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
          CLAUDE_CONFIG_DIR: configDirectory,
        },
      );
      writeSession(configDirectory, 'session', [{ finished: true }]);
      const facts = new ProcRunningSubagentFactsRepository(
        procDirectory,
      ).listFacts();
      expect(facts[0].unfinishedClaudeSubagentCount).toBe(0);
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('reports the session ids of a worker from its transcripts modified since its start', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      const configDirectory = path.join(procDirectory, 'config');
      writeProcess(
        procDirectory,
        10,
        1,
        ['claude', '-p', 'Take ownership of issue'],
        {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
          CLAUDE_CONFIG_DIR: configDirectory,
        },
      );
      writeSession(configDirectory, 'at-start', [], 1_000_000);
      writeSession(configDirectory, 'new-session', [], 1_500_000);
      writeSession(configDirectory, 'old-session', [], 900_000);
      const fact = new ProcRunningSubagentFactsRepository(
        procDirectory,
        undefined,
        undefined,
        undefined,
        undefined,
      ).listFacts()[0];
      expect(fact.sessionIds).toEqual(['at-start', 'new-session']);
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('reports the session id of a codex process from CLAUDE_CODE_SESSION_ID', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      writeProcess(procDirectory, 10, 1, ['node', '/opt/codex', 'exec'], {
        CLAUDE_CODE_SESSION_ID: 'codex-session',
      });
      writeProcess(procDirectory, 11, 1, ['node', '/opt/codex', 'exec'], {});
      const facts = new ProcRunningSubagentFactsRepository(
        procDirectory,
      ).listFacts();
      expect(facts.find((fact) => fact.pid === 10)?.sessionIds).toEqual([
        'codex-session',
      ]);
      expect(facts.find((fact) => fact.pid === 11)?.sessionIds).toEqual([]);
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('counts the real session of a worker even when its inherited session id names another session', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      const configDirectory = path.join(procDirectory, 'config');
      writeProcess(
        procDirectory,
        10,
        1,
        ['claude', '-p', 'Take ownership of issue'],
        {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
          CLAUDE_CONFIG_DIR: configDirectory,
          CLAUDE_CODE_SESSION_ID: 'inherited-from-launcher',
        },
      );
      writeSession(configDirectory, 'real-session', [{ finished: false }]);
      writeSession(configDirectory, 'inherited-from-launcher', []);
      expect(
        new ProcRunningSubagentFactsRepository(procDirectory).listFacts()[0]
          .unfinishedClaudeSubagentCount,
      ).toBe(1);
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('ignores sessions whose transcript was last updated before the worker started', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      const configDirectory = path.join(procDirectory, 'config');
      writeProcess(
        procDirectory,
        10,
        1,
        ['claude', '-p', 'Take ownership of issue'],
        {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
          CLAUDE_CONFIG_DIR: configDirectory,
        },
      );
      fs.writeFileSync(
        path.join(procDirectory, 'stat'),
        'cpu 0 0 0 0\nbtime 9999999999\n',
      );
      writeSession(configDirectory, 'old-session', [{ finished: false }]);
      expect(
        new ProcRunningSubagentFactsRepository(procDirectory).listFacts()[0]
          .unfinishedClaudeSubagentCount,
      ).toBe(0);
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('counts a session whose subagents directory does not exist yet as zero', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      const configDirectory = path.join(procDirectory, 'config');
      writeProcess(
        procDirectory,
        10,
        1,
        ['claude', '-p', 'Take ownership of issue'],
        {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
          CLAUDE_CONFIG_DIR: configDirectory,
        },
      );
      fs.mkdirSync(path.join(configDirectory, 'projects', 'stray-session'), {
        recursive: true,
      });
      fs.mkdirSync(
        path.join(
          configDirectory,
          'projects',
          PROJECT_DIRECTORY_NAME,
          'session',
        ),
        {
          recursive: true,
        },
      );
      fs.writeFileSync(
        path.join(
          configDirectory,
          'projects',
          PROJECT_DIRECTORY_NAME,
          'session.jsonl',
        ),
        '{}\n',
      );
      fs.writeFileSync(
        path.join(configDirectory, 'projects', 'stray-file.txt'),
        'not a project directory',
      );
      expect(
        new ProcRunningSubagentFactsRepository(procDirectory).listFacts()[0]
          .unfinishedClaudeSubagentCount,
      ).toBe(0);
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('counts a config directory without a projects directory as zero', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      const configDirectory = path.join(procDirectory, 'config');
      fs.mkdirSync(configDirectory, { recursive: true });
      writeProcess(
        procDirectory,
        10,
        1,
        ['claude', '-p', 'Take ownership of issue'],
        {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
          CLAUDE_CONFIG_DIR: configDirectory,
        },
      );
      expect(
        new ProcRunningSubagentFactsRepository(procDirectory).listFacts()[0]
          .unfinishedClaudeSubagentCount,
      ).toBe(0);
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('treats subagent metadata that vanished after it was listed as unreadable', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      const configDirectory = path.join(procDirectory, 'config');
      writeProcess(
        procDirectory,
        10,
        1,
        ['claude', '-p', 'Take ownership of issue'],
        {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
          CLAUDE_CONFIG_DIR: configDirectory,
        },
      );
      const subagentsDirectory = writeSession(configDirectory, 'session', []);
      fs.symlinkSync(
        path.join(subagentsDirectory, 'gone.json'),
        path.join(subagentsDirectory, 'broken.meta.json'),
      );
      expect(
        new ProcRunningSubagentFactsRepository(procDirectory).listFacts()[0]
          .unfinishedClaudeSubagentCount,
      ).toBeNull();
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });

  it('treats subagent metadata that parses to a non-object as unreadable', () => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      const configDirectory = path.join(procDirectory, 'config');
      writeProcess(
        procDirectory,
        10,
        1,
        ['claude', '-p', 'Take ownership of issue'],
        {
          CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
          CLAUDE_CONFIG_DIR: configDirectory,
        },
      );
      const subagentsDirectory = writeSession(configDirectory, 'session', []);
      fs.writeFileSync(path.join(subagentsDirectory, 'array.meta.json'), '[]');
      expect(
        new ProcRunningSubagentFactsRepository(procDirectory).listFacts()[0]
          .unfinishedClaudeSubagentCount,
      ).toBeNull();
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  });
});

type AgentFixture = {
  id: string;
  meta: Record<string, unknown>;
  transcript: string[];
  transcriptPresent?: boolean;
};

const TOOL_RESULT = (toolUseId: string, content = 'done'): string =>
  JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content }],
    },
  });

const LAUNCH_RESULT = (toolUseId: string): string =>
  TOOL_RESULT(toolUseId, 'Async agent launched successfully.');

const NOTIFICATION = (toolUseId: string): string =>
  JSON.stringify({
    type: 'queue-operation',
    operation: 'enqueue',
    content: `<task-notification>\n<task-id>x</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>completed</status>\n</task-notification>`,
  });

const AGENT_LINE = (timestamp = '2026-12-13T02:33:56.139Z'): string =>
  JSON.stringify({ type: 'user', timestamp, agentId: 'x' });

const writeAgentSession = (
  configDirectory: string,
  session: string,
  sessionLines: string[],
  agents: AgentFixture[],
): void => {
  const projectDirectory = path.join(
    configDirectory,
    'projects',
    PROJECT_DIRECTORY_NAME,
  );
  const subagentsDirectory = path.join(projectDirectory, session, 'subagents');
  fs.mkdirSync(subagentsDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(projectDirectory, `${session}.jsonl`),
    `${sessionLines.join('\n')}\n`,
  );
  for (const agent of agents) {
    fs.writeFileSync(
      path.join(subagentsDirectory, `agent-${agent.id}.meta.json`),
      JSON.stringify(agent.meta),
    );
    if (agent.transcriptPresent === false) continue;
    fs.writeFileSync(
      path.join(subagentsDirectory, `agent-${agent.id}.jsonl`),
      `${agent.transcript.join('\n')}\n`,
    );
    fs.utimesSync(
      path.join(subagentsDirectory, `agent-${agent.id}.jsonl`),
      1_000,
      1_000,
    );
  }
};

const countWorkerSubagents = (
  procDirectory: string,
  configDirectory: string,
): number | null | undefined => {
  writeProcess(
    procDirectory,
    10,
    1,
    ['claude', '-p', 'Take ownership of issue'],
    {
      CLAUDE_CODE_OAUTH_TOKEN: 'token-alpha',
      CLAUDE_CONFIG_DIR: configDirectory,
    },
  );
  return new ProcRunningSubagentFactsRepository(procDirectory).listFacts()[0]
    ?.unfinishedClaudeSubagentCount;
};

describe('ProcRunningSubagentFactsRepository subagent end rule', () => {
  const withProcess = (
    run: (procDirectory: string, configDirectory: string) => void,
  ): void => {
    const procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-proc-'));
    try {
      run(procDirectory, path.join(procDirectory, 'config'));
    } finally {
      fs.rmSync(procDirectory, { recursive: true, force: true });
    }
  };

  it('counts a foreground subagent with no tool result, though its transcript is over ten minutes old', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        ['{"type":"assistant"}'],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_a' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(1);
    });
  });

  it('does not count a foreground subagent whose tool result sits before a later quoted copy of its id', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        [
          '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_a"}]}}',
          TOOL_RESULT('toolu_a'),
          JSON.stringify({ type: 'assistant', text: 'x'.repeat(256 * 1024) }),
          '{"type":"assistant","tool_name":"Agent","tool_use_id":"toolu_a"}',
        ],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_a' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(0);
    });
  });

  it('does not count a foreground subagent once its tool result is in the session transcript', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        ['{"type":"assistant"}', TOOL_RESULT('toolu_a')],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_a' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(0);
    });
  });

  it('does not count a subagent whose interrupted session wrote its tool result when it was resumed', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        [
          TOOL_RESULT('toolu_a', '[Request interrupted by user]'),
          '{"type":"assistant"}',
        ],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_a' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(0);
    });
  });

  it('ignores a tool result that names another tool use id', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        [TOOL_RESULT('toolu_other')],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_a' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(1);
    });
  });

  it('does not end a subagent from a record that is not a tool result but names its tool use id', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        [
          '{"type":"progress","tool_use_id":"toolu_a","message":{"content":"working"}}',
        ],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_a' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(1);
    });
  });

  it('ends a background subagent on its task notification when its launch is in an earlier file', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        [NOTIFICATION('toolu_bg')],
        [
          {
            id: 'bg',
            meta: { requestShape: 'background', toolUseId: 'toolu_bg' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(0);
    });
  });

  it('does not end a background subagent from a task notification quoted inside a tool output', () => {
    withProcess((procDirectory, configDirectory) => {
      const quoted = JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_read',
              content: NOTIFICATION('toolu_bg'),
            },
          ],
        },
      });
      writeAgentSession(
        configDirectory,
        'session',
        [LAUNCH_RESULT('toolu_bg'), quoted],
        [
          {
            id: 'bg',
            meta: { requestShape: 'background', toolUseId: 'toolu_bg' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(1);
    });
  });

  it('does not end a background subagent from a notification nested in a tool result text block', () => {
    withProcess((procDirectory, configDirectory) => {
      const nested = JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_read',
              content: [
                {
                  type: 'text',
                  text: '<task-notification>\n<task-id>x</task-id>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>\n</task-notification>',
                },
              ],
            },
          ],
        },
      });
      writeAgentSession(
        configDirectory,
        'session',
        [LAUNCH_RESULT('toolu_bg'), nested],
        [
          {
            id: 'bg',
            meta: { requestShape: 'background', toolUseId: 'toolu_bg' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(1);
    });
  });

  it('does not end a foreground subagent from a tool use id quoted inside a tool output string', () => {
    withProcess((procDirectory, configDirectory) => {
      const quoted = JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_read',
              content: '{"type":"tool_result","tool_use_id":"toolu_a"}',
            },
          ],
        },
      });
      writeAgentSession(
        configDirectory,
        'session',
        [quoted],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_a' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(1);
    });
  });

  it('counts a background subagent that has only its launch result', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        [LAUNCH_RESULT('toolu_bg')],
        [
          {
            id: 'bg',
            meta: { requestShape: 'background', toolUseId: 'toolu_bg' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(1);
    });
  });

  it('does not count a background subagent once its task notification is written', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        [LAUNCH_RESULT('toolu_bg'), NOTIFICATION('toolu_bg')],
        [
          {
            id: 'bg',
            meta: { requestShape: 'background', toolUseId: 'toolu_bg' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(0);
    });
  });

  it('does not count a nested subagent whose parent has a tool result', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        [TOOL_RESULT('toolu_parent')],
        [
          {
            id: 'parent',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_parent' },
            transcript: [AGENT_LINE(), TOOL_RESULT('toolu_child')],
          },
          {
            id: 'child',
            meta: {
              requestShape: 'foreground',
              toolUseId: 'toolu_child',
              parentAgentId: 'parent',
            },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(0);
    });
  });

  it('counts a nested subagent while its parent has no tool result', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        ['{"type":"assistant"}'],
        [
          {
            id: 'parent',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_parent' },
            transcript: [AGENT_LINE()],
          },
          {
            id: 'child',
            meta: {
              requestShape: 'foreground',
              toolUseId: 'toolu_child',
              parentAgentId: 'parent',
            },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(2);
    });
  });

  it('does not count a subagent that started before the worker process started', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        ['{"type":"assistant"}'],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_a' },
            transcript: [AGENT_LINE('1970-01-01T00:10:00.000Z')],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(0);
    });
  });

  it('does not count a subagent whose transcript has vanished', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        ['{"type":"assistant"}'],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground', toolUseId: 'toolu_a' },
            transcript: [],
            transcriptPresent: false,
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(0);
    });
  });

  it('counts a subagent with no tool use id, since no record can end it', () => {
    withProcess((procDirectory, configDirectory) => {
      writeAgentSession(
        configDirectory,
        'session',
        [TOOL_RESULT('toolu_a')],
        [
          {
            id: 'a',
            meta: { requestShape: 'foreground' },
            transcript: [AGENT_LINE()],
          },
        ],
      );
      expect(countWorkerSubagents(procDirectory, configDirectory)).toBe(1);
    });
  });

  it('reports no worker and no count once the worker process has exited', () => {
    withProcess((procDirectory) => {
      const facts = new ProcRunningSubagentFactsRepository(
        procDirectory,
      ).listFacts();
      expect(facts.filter((fact) => fact.kind === 'claude-worker')).toEqual([]);
    });
  });
});
