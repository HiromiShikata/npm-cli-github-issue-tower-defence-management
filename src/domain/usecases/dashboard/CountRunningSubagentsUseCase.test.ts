import {
  ProcessFact,
  SubagentEndEvidence,
  SubagentRecord,
  countRunningSubagentsByWorkerKey,
  countUnfinishedSubagents,
} from './CountRunningSubagentsUseCase';

const STARTED_AT_MS = 1_000_000;

const subagent = (
  agentId: string,
  overrides: Partial<SubagentRecord> = {},
): SubagentRecord => ({
  agentId,
  finished: false,
  requestShape: 'foreground',
  toolUseId: `toolu_${agentId}`,
  parentAgentId: null,
  startedAtMs: STARTED_AT_MS + 1,
  ...overrides,
});

const evidence = (
  toolResultIds: string[] = [],
  notificationIds: string[] = [],
): SubagentEndEvidence => ({
  toolResultIds: new Set(toolResultIds),
  notificationIds: new Set(notificationIds),
});

describe('countUnfinishedSubagents', () => {
  it('counts a foreground subagent that has no tool result yet', () => {
    expect(
      countUnfinishedSubagents([subagent('a')], evidence(), STARTED_AT_MS),
    ).toBe(1);
  });

  it('does not count a foreground subagent once its tool result exists', () => {
    expect(
      countUnfinishedSubagents(
        [subagent('a')],
        evidence(['toolu_a']),
        STARTED_AT_MS,
      ),
    ).toBe(0);
  });

  it('counts a background subagent that has only its launch result', () => {
    expect(
      countUnfinishedSubagents(
        [subagent('a', { requestShape: 'background' })],
        evidence(['toolu_a']),
        STARTED_AT_MS,
      ),
    ).toBe(1);
  });

  it('does not count a background subagent once its task notification exists', () => {
    expect(
      countUnfinishedSubagents(
        [subagent('a', { requestShape: 'background' })],
        evidence(['toolu_a'], ['toolu_a']),
        STARTED_AT_MS,
      ),
    ).toBe(0);
  });

  it('does not count a subagent whose metadata says finished', () => {
    expect(
      countUnfinishedSubagents(
        [subagent('a', { finished: true })],
        evidence(),
        STARTED_AT_MS,
      ),
    ).toBe(0);
  });

  it('counts a subagent without a tool use id, since nothing can end it', () => {
    expect(
      countUnfinishedSubagents(
        [subagent('a', { toolUseId: null })],
        evidence(['toolu_a']),
        STARTED_AT_MS,
      ),
    ).toBe(1);
  });

  it('does not count a subagent that started before the worker started', () => {
    expect(
      countUnfinishedSubagents(
        [subagent('a', { startedAtMs: STARTED_AT_MS - 1 })],
        evidence(),
        STARTED_AT_MS,
      ),
    ).toBe(0);
  });

  it('counts a subagent with no start time that is not ended by any other rule', () => {
    expect(
      countUnfinishedSubagents(
        [subagent('a', { startedAtMs: null })],
        evidence(),
        STARTED_AT_MS,
      ),
    ).toBe(1);
  });

  it('does not count a nested subagent whose parent has ended', () => {
    expect(
      countUnfinishedSubagents(
        [
          subagent('parent', { finished: true }),
          subagent('child', {
            toolUseId: 'toolu_child',
            parentAgentId: 'parent',
          }),
        ],
        evidence(),
        STARTED_AT_MS,
      ),
    ).toBe(0);
  });

  it('does not count a nested subagent whose parent tool use has a result', () => {
    expect(
      countUnfinishedSubagents(
        [
          subagent('parent', { toolUseId: 'toolu_parent' }),
          subagent('child', { parentAgentId: 'parent' }),
        ],
        evidence(['toolu_parent']),
        STARTED_AT_MS,
      ),
    ).toBe(0);
  });

  it('counts a nested subagent while its parent is still running', () => {
    expect(
      countUnfinishedSubagents(
        [
          subagent('parent', { toolUseId: 'toolu_parent' }),
          subagent('child', { parentAgentId: 'parent' }),
        ],
        evidence(),
        STARTED_AT_MS,
      ),
    ).toBe(2);
  });

  it('terminates when a parent chain refers back to itself', () => {
    expect(
      countUnfinishedSubagents(
        [
          subagent('a', { parentAgentId: 'b', toolUseId: null }),
          subagent('b', { parentAgentId: 'a', toolUseId: null }),
        ],
        evidence(),
        STARTED_AT_MS,
      ),
    ).toBe(2);
  });

  it('counts a subagent silent for over ten minutes as long as no end record exists', () => {
    expect(
      countUnfinishedSubagents([subagent('a')], evidence(), STARTED_AT_MS),
    ).toBe(1);
  });
});

const worker = (
  pid: number,
  ppid: number,
  workerKey: string,
  count: number | null,
  sessionIds: string[] = [],
): ProcessFact => ({
  pid,
  ppid,
  kind: 'claude-worker',
  workerKey,
  unfinishedClaudeSubagentCount: count,
  sessionIds,
});

const codex = (
  pid: number,
  ppid: number,
  sessionIds: string[] = [],
): ProcessFact => ({
  pid,
  ppid,
  kind: 'codex-launcher',
  workerKey: null,
  unfinishedClaudeSubagentCount: null,
  sessionIds,
});

const other = (pid: number, ppid: number): ProcessFact => ({
  pid,
  ppid,
  kind: 'other',
  workerKey: null,
  unfinishedClaudeSubagentCount: null,
  sessionIds: [],
});

describe('countRunningSubagentsByWorkerKey', () => {
  it.each([
    {
      name: 'sums unfinished Claude subagents per worker token',
      facts: [
        worker(10, 1, 'claude-worker-key', 2),
        worker(20, 1, 'claude-worker-key', 3),
      ],
      expected: {
        claude: [['claude-worker-key', 5]],
        codex: [],
        unreadable: [],
        unattributed: [],
      },
    },
    {
      name: 'attributes Codex launchers to the nearest worker ancestor',
      facts: [
        worker(10, 1, 'claude-worker-key', 1),
        other(11, 10),
        codex(12, 11),
      ],
      expected: {
        claude: [['claude-worker-key', 1]],
        codex: [['claude-worker-key', 1]],
        unreadable: [],
        unattributed: [],
      },
    },
    {
      name: 'drops Codex launchers without a worker ancestor',
      facts: [codex(12, 99)],
      expected: { claude: [], codex: [], unreadable: [], unattributed: [12] },
    },
    {
      name: 'does not count timeout wrappers or native Codex processes',
      facts: [
        worker(10, 1, 'claude-worker-key', 0),
        other(11, 10),
        other(12, 10),
      ],
      expected: {
        claude: [['claude-worker-key', 0]],
        codex: [],
        unreadable: [],
        unattributed: [],
      },
    },
    {
      name: 'ignores dead workers because they are absent from facts',
      facts: [codex(12, 10)],
      expected: { claude: [], codex: [], unreadable: [], unattributed: [12] },
    },
    {
      name: 'reports unreadable worker counts without counting them',
      facts: [worker(10, 1, 'claude-worker-key', null), codex(12, 10)],
      expected: {
        claude: [],
        codex: [['claude-worker-key', 1]],
        unreadable: [10],
        unattributed: [],
      },
    },
    {
      name: 'terminates on a parent cycle or missing parent',
      facts: [codex(12, 13), other(13, 12), codex(14, 99)],
      expected: {
        claude: [],
        codex: [],
        unreadable: [],
        unattributed: [12, 14],
      },
    },
  ])('$name', ({ facts, expected }) => {
    const result = countRunningSubagentsByWorkerKey(facts);
    expect([...result.claudeByWorkerKey]).toEqual(expected.claude);
    expect([...result.codexByWorkerKey]).toEqual(expected.codex);
    expect(result.unreadableWorkerPids).toEqual(expected.unreadable);
    expect(result.unattributedCodexPids).toEqual(expected.unattributed);
  });

  it('lists each unmeasured worker key once, sorted, and keeps readable keys out of it', () => {
    const result = countRunningSubagentsByWorkerKey([
      worker(10, 1, 'worker-beta', null),
      worker(11, 1, 'worker-alpha', null),
      worker(12, 1, 'worker-beta', null),
      worker(13, 1, 'worker-gamma', 4),
    ]);
    expect(result.unmeasuredWorkerKeys).toEqual([
      'worker-alpha',
      'worker-beta',
    ]);
    expect(result.unreadableWorkerPids).toEqual([10, 11, 12]);
    expect([...result.claudeByWorkerKey]).toEqual([['worker-gamma', 4]]);
  });

  it('attributes a re-parented codex run to the one live worker that holds its session', () => {
    const result = countRunningSubagentsByWorkerKey([
      worker(10, 1, 'worker-key', 0, ['session-id']),
      codex(20, 1, ['session-id']),
    ]);
    expect(result.codexByWorkerKey).toEqual(new Map([['worker-key', 1]]));
    expect(result.unattributedCodexPids).toEqual([]);
  });

  it('counts a codex run that spans a wrapper and its native child once', () => {
    const result = countRunningSubagentsByWorkerKey([
      worker(10, 1, 'worker-key', 0, ['session-id']),
      codex(20, 1, ['session-id']),
      codex(21, 20, ['session-id']),
    ]);
    expect(result.codexByWorkerKey).toEqual(new Map([['worker-key', 1]]));
  });

  it('does not attribute a codex run that no live worker holds', () => {
    const result = countRunningSubagentsByWorkerKey([
      codex(20, 1, ['session-id']),
    ]);
    expect(result.codexByWorkerKey).toEqual(new Map());
    expect(result.unattributedCodexPids).toEqual([20]);
  });

  it('does not attribute a codex run whose session two live workers both hold', () => {
    const result = countRunningSubagentsByWorkerKey([
      worker(10, 1, 'worker-a', 0, ['session-id']),
      worker(11, 1, 'worker-b', 0, ['session-id']),
      codex(20, 1, ['session-id']),
    ]);
    expect(result.codexByWorkerKey).toEqual(new Map());
    expect(result.unattributedCodexPids).toEqual([20]);
  });

  it('attributes a codex run to its ancestor worker before the session match', () => {
    const result = countRunningSubagentsByWorkerKey([
      worker(10, 1, 'worker-a', 0),
      worker(11, 1, 'worker-b', 0, ['session-id']),
      codex(20, 10, ['session-id']),
    ]);
    expect(result.codexByWorkerKey).toEqual(new Map([['worker-a', 1]]));
    expect(result.unattributedCodexPids).toEqual([]);
  });

  it('counts a codex run under a worker ancestor', () => {
    const result = countRunningSubagentsByWorkerKey([
      worker(10, 1, 'worker-key', 0),
      codex(20, 10),
    ]);
    expect(result.codexByWorkerKey).toEqual(new Map([['worker-key', 1]]));
  });

  it('does not attribute a codex run with no session id and no worker ancestor', () => {
    const result = countRunningSubagentsByWorkerKey([codex(20, 1)]);
    expect(result.codexByWorkerKey).toEqual(new Map());
    expect(result.unattributedCodexPids).toEqual([20]);
  });
});
