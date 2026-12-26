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
): string => {
  const projectDirectory = path.join(
    configDirectory,
    'projects',
    PROJECT_DIRECTORY_NAME,
  );
  const subagentsDirectory = path.join(projectDirectory, session, 'subagents');
  fs.mkdirSync(subagentsDirectory, { recursive: true });
  fs.writeFileSync(path.join(projectDirectory, `${session}.jsonl`), '{}\n');
  metadata.forEach((entry, index) =>
    fs.writeFileSync(
      path.join(subagentsDirectory, `subagent-${index}.meta.json`),
      JSON.stringify(entry),
    ),
  );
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
