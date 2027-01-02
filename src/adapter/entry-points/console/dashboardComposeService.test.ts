import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildComposeDashboardInput,
  parseTdpmCacheData,
  readProjectRowWithFreshness,
} from './dashboardComposeService';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { CLOSE_EVENTS_FILE_NAME } from './consoleCloseEventStore';

const makeDataDir = (): string =>
  fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-compose-'));

const writeProject = (dataDir: string, code: string, body: unknown): void => {
  fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'projects', `${code}.json`),
    JSON.stringify(body),
  );
};

describe('buildComposeDashboardInput', () => {
  it('returns a deferred issue change from the pending directory', async () => {
    const dataDir = makeDataDir();
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-cache-'));
    try {
      writeProject(dataDir, 'acme', {
        capturedAt: '2026-06-26T12:00:00.000Z',
        assigneeLogin: 'owner',
        allIssuesCacheDir: cacheDir,
        todo: 1,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        consoleTodoByHumanCount: 1,
        consoleAwaitingOwnerCount: 0,
      });
      fs.writeFileSync(
        path.join(cacheDir, 'latest.json'),
        JSON.stringify({
          lastFetchedAt: '2026-06-26T12:05:00.000Z',
          issues: [
            {
              nameWithOwner: 'example-org/repo',
              itemId: 'ITEM_1',
              url: 'https://github.com/example-org/repo/issues/1',
              number: 1,
              title: 'Issue 1',
              labels: [],
              assignees: ['owner'],
              status: 'Todo by human',
              isClosed: false,
              dependedIssueUrls: [],
              nextActionDate: null,
              nextActionHour: null,
              createdAt: '2026-06-01T00:00:00.000Z',
              updatedAt: '2026-06-26T12:00:00.000Z',
            },
          ],
        }),
      );
      const cache = new LocalStorageCacheRepository(
        new LocalStorageRepository(),
        path.dirname(cacheDir),
      );
      await cache.appendPendingPatch(path.basename(cacheDir), {
        kind: 'issueFields',
        itemId: 'ITEM_1',
        patch: { status: 'Awaiting Owner' },
      });

      const result = readProjectRowWithFreshness(dataDir, 'acme');

      expect(result.row).toMatchObject({ todo: 0, consoleTodoByHumanCount: 0 });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(cacheDir, { recursive: true, force: true });
      fs.rmSync(`${cacheDir}.pending`, { recursive: true, force: true });
    }
  });

  it('uses the stored row when latest.json is missing', () => {
    const dataDir = makeDataDir();
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-cache-'));
    try {
      writeProject(dataDir, 'acme', {
        capturedAt: '2026-06-26T12:00:00.000Z',
        assigneeLogin: 'owner',
        allIssuesCacheDir: cacheDir,
        todo: 1,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        consoleTodoByHumanCount: 1,
        consoleAwaitingOwnerCount: 0,
      });

      expect(readProjectRowWithFreshness(dataDir, 'acme')).toMatchObject({
        row: { todo: 1 },
        capturedAt: '2026-06-26T12:00:00.000Z',
      });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('falls back to the stored row when a fresher cache cannot be recomputed', () => {
    const dataDir = makeDataDir();
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-cache-'));
    try {
      const storedRow = {
        capturedAt: '2026-06-26T12:00:00.000Z',
        assigneeLogin: 'HiromiShikata',
        allIssuesCacheDir: cacheDir,
        todo: 1,
        qc: 2,
        fail: 3,
        pr: 4,
        ws: 5,
        dep: 6,
        blocker: 7,
        humanPendingRed: 8,
        humanPendingYellow: 9,
        consoleTodoByHumanCount: 10,
        consoleAwaitingOwnerCount: 11,
      };
      writeProject(dataDir, 'acme', storedRow);
      fs.writeFileSync(
        path.join(cacheDir, 'latest.json'),
        JSON.stringify({
          lastFetchedAt: '2026-06-26T12:05:00.000Z',
          project: { story: { stories: [] } },
          issues: [{ status: 'Awaiting Owner' }],
        }),
      );

      const result = readProjectRowWithFreshness(dataDir, 'acme');
      expect(result).not.toBeNull();
      if (result === null) throw new Error('expected a stored project row');
      if (result.row === null)
        throw new Error('expected a stored dashboard row');
      expect(result.row.todo).toBe(1);
      expect(result.row.blocker).toBe(7);
      expect(result.capturedAt).toBe('2026-06-26T12:00:00.000Z');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });
  it('reads every requested project code in order and yields null for absent files', () => {
    const dataDir = makeDataDir();
    try {
      writeProject(dataDir, 'acme', {
        pjcode: 'acme',
        capturedAt: 'x',
        todo: 1,
        qc: 2,
        fail: 0,
        pr: 0,
        ws: 4,
        dep: 1,
        blocker: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      });
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme', 'initech'],
      });
      expect(input.projects).toEqual([
        {
          code: 'ac',
          row: {
            todo: 1,
            qc: 2,
            fail: 0,
            pr: 0,
            ws: 4,
            dep: 1,
            blocker: 0,
            humanPendingRed: 0,
            humanPendingYellow: 0,
            consoleTodoByHumanCount: 0,
            consoleAwaitingOwnerCount: 0,
          },
          closeEventCounts: { h1: 0, h3: 0, h5: 0 },
          rowCapturedAt: null,
        },
        {
          code: 'in',
          row: null,
          closeEventCounts: { h1: 0, h3: 0, h5: 0 },
          rowCapturedAt: null,
        },
      ]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('treats a project file with a missing field as an absent row', () => {
    const dataDir = makeDataDir();
    try {
      writeProject(dataDir, 'acme', { todo: 1 });
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
      });
      expect(input.projects[0].row).toBeNull();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('parses a project file that still carries a legacy humanPendingBlue value and drops the field', () => {
    const dataDir = makeDataDir();
    try {
      writeProject(dataDir, 'acme', {
        capturedAt: '2026-06-26T12:00:00.000Z',
        todo: 1,
        qc: 2,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        humanPendingRed: 3,
        humanPendingYellow: 4,
        humanPendingBlue: 7,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      });
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
      });
      const row = input.projects[0].row;
      expect(row?.humanPendingRed).toBe(3);
      expect(row?.humanPendingYellow).toBe(4);
      expect(row).not.toHaveProperty('humanPendingBlue');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
  it('treats malformed JSON as an absent row', () => {
    const dataDir = makeDataDir();
    try {
      fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
      fs.writeFileSync(path.join(dataDir, 'projects', 'acme.json'), 'not json');
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
      });
      expect(input.projects[0].row).toBeNull();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reads consoleTodoByHumanCount and consoleAwaitingOwnerCount from a project file', () => {
    const dataDir = makeDataDir();
    try {
      writeProject(dataDir, 'acme', {
        pjcode: 'acme',
        capturedAt: 'x',
        todo: 1,
        qc: 2,
        fail: 0,
        pr: 0,
        ws: 4,
        dep: 1,
        blocker: 0,
        consoleTodoByHumanCount: 7,
        consoleAwaitingOwnerCount: 3,
      });
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
      });
      expect(input.projects[0].row?.consoleTodoByHumanCount).toBe(7);
      expect(input.projects[0].row?.consoleAwaitingOwnerCount).toBe(3);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it.each([
    { fieldName: 'consoleTodoByHumanCount' as const },
    { fieldName: 'consoleAwaitingOwnerCount' as const },
  ])(
    'treats a project file missing $fieldName as an absent row',
    ({ fieldName }) => {
      const dataDir = makeDataDir();
      try {
        const body: Record<string, unknown> = {
          pjcode: 'acme',
          capturedAt: 'x',
          todo: 1,
          qc: 2,
          fail: 0,
          pr: 0,
          ws: 4,
          dep: 1,
          blocker: 0,
          consoleTodoByHumanCount: 7,
          consoleAwaitingOwnerCount: 3,
        };
        delete body[fieldName];
        writeProject(dataDir, 'acme', body);
        const input = buildComposeDashboardInput({
          dashboardDataDir: dataDir,
          projectNames: ['acme'],
        });
        expect(input.projects[0].row).toBeNull();
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    },
  );

  it('reads machine status from machine-status.json', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'machine-status.json'),
        JSON.stringify({
          memPct: 55,
          cpuPct: 62,
          diskPct: 89,
          diskWaitProcessCount: 7,
          swapUsedPercent: 63,
          load: [16, 23, 40],
          cycleMinutes: 14,
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.machineStatus).toEqual({
        memPct: 55,
        cpuPct: 62,
        diskPct: 89,
        disks: null,
        load: [16, 23, 40],
        cycleMinutes: 14,
        diskWaitProcessCount: 7,
        swapUsedPercent: 63,
        hostname: null,
        configuredName: null,
        capturedAtMs: null,
        runqueue: null,
        ioPressureSome60: null,
      });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reads a disks array from machine-status.json', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'machine-status.json'),
        JSON.stringify({
          memPct: 55,
          cpuPct: 62,
          diskPct: 89,
          disks: [
            { title: 'D', pct: 89 },
            { title: 'S', pct: 41 },
          ],
          load: [16, 23, 40],
          cycleMinutes: 14,
          diskWaitProcessCount: 7,
          swapUsedPercent: 63,
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.machineStatus?.disks).toEqual([
        { title: 'D', pct: 89 },
        { title: 'S', pct: 41 },
      ]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('preserves a null cycleMinutes from machine-status.json', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'machine-status.json'),
        JSON.stringify({
          memPct: 1,
          cpuPct: 2,
          diskPct: 3,
          load: [0, 0, 0],
          cycleMinutes: null,
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.machineStatus?.cycleMinutes).toBeNull();
      expect(input.machineStatus?.diskWaitProcessCount).toBeNull();
      expect(input.machineStatus?.swapUsedPercent).toBeNull();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('yields a null machine status when the file is absent', () => {
    const dataDir = makeDataDir();
    try {
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.machineStatus).toBeNull();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reads token statuses from token-status.json and skips malformed entries', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'token-status.json'),
        JSON.stringify({
          tokens: [
            {
              name: 'alice',
              fiveHourUtilizationPercent: 10,
              fiveHourResetSeconds: 3600,
              sevenDayUtilizationPercent: 12,
              sevenDayResetSeconds: 432000,
              color: 'G',
              prep: 2,
              hum: 1,
              claudeSubagentCount: 4,
              codexSubagentCount: 2,
            },
            { fiveHourUtilizationPercent: 5 },
          ],
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.tokens).toEqual([
        {
          name: 'alice',
          fiveHourUtilizationPercent: 10,
          fiveHourResetSeconds: 3600,
          sevenDayUtilizationPercent: 12,
          sevenDayResetSeconds: 432000,
          color: 'G',
          prep: 2,
          hum: 1,
          claudeSubagentCount: 4,
          codexSubagentCount: 2,
        },
      ]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('keeps every token row of a token-status.json written before the subagent columns existed', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'token-status.json'),
        JSON.stringify({
          tokens: [
            {
              name: 'alice',
              fiveHourUtilizationPercent: 10,
              fiveHourResetSeconds: 3600,
              sevenDayUtilizationPercent: 12,
              sevenDayResetSeconds: 432000,
              color: 'G',
              prep: 2,
              hum: 1,
            },
          ],
          capturedAt: 'x',
        }),
      );
      expect(
        buildComposeDashboardInput({
          dashboardDataDir: dataDir,
          projectNames: [],
        }).tokens,
      ).toEqual([
        {
          name: 'alice',
          fiveHourUtilizationPercent: 10,
          fiveHourResetSeconds: 3600,
          sevenDayUtilizationPercent: 12,
          sevenDayResetSeconds: 432000,
          color: 'G',
          prep: 2,
          hum: 1,
          claudeSubagentCount: null,
          codexSubagentCount: null,
        },
      ]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it.each([
    [
      'missing Claude subagent count',
      { codexSubagentCount: 1 },
      { claudeSubagentCount: null, codexSubagentCount: 1 },
    ],
    [
      'negative Claude subagent count',
      { claudeSubagentCount: -1, codexSubagentCount: 1 },
      { claudeSubagentCount: null, codexSubagentCount: 1 },
    ],
    [
      'non-integer Codex subagent count',
      { claudeSubagentCount: 1, codexSubagentCount: 1.5 },
      { claudeSubagentCount: 1, codexSubagentCount: null },
    ],
  ])(
    'reads a token row with %s as an unavailable count instead of dropping it',
    (_name, counts, expectedCounts) => {
      const dataDir = makeDataDir();
      try {
        fs.writeFileSync(
          path.join(dataDir, 'token-status.json'),
          JSON.stringify({
            tokens: [{ name: 'alpha', prep: 0, hum: 0, ...counts }],
          }),
        );
        const tokens = buildComposeDashboardInput({
          dashboardDataDir: dataDir,
          projectNames: [],
        }).tokens;
        expect(tokens).toHaveLength(1);
        expect(tokens[0]).toMatchObject(expectedCounts);
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    },
  );

  it('reads the ownerless Codex subagent count from token-status.json', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'token-status.json'),
        JSON.stringify({
          tokens: [],
          sevenDayWindowAggregate: null,
          ownerlessCodexSubagentCount: 3,
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.ownerlessCodexSubagentCount).toBe(3);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reads the seven day window aggregate from token-status.json', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'token-status.json'),
        JSON.stringify({
          tokens: [],
          sevenDayWindowAggregate: {
            usedPercent: 63.5,
            includedTokenCount: 9,
            totalTokenCount: 10,
          },
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.sevenDayWindowAggregate).toEqual({
        usedPercent: 63.5,
        includedTokenCount: 9,
        totalTokenCount: 10,
      });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reads a token-status.json written without the seven day window aggregate', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'token-status.json'),
        JSON.stringify({
          tokens: [
            {
              name: 'alice',
              fiveHourUtilizationPercent: 10,
              fiveHourResetSeconds: 3600,
              sevenDayUtilizationPercent: 12,
              sevenDayResetSeconds: 432000,
              color: 'G',
              prep: 2,
              hum: 1,
              claudeSubagentCount: 0,
              codexSubagentCount: 0,
            },
          ],
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.sevenDayWindowAggregate).toBeNull();
      expect(input.tokens).toHaveLength(1);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('ignores a seven day window aggregate with a missing field', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'token-status.json'),
        JSON.stringify({
          tokens: [],
          sevenDayWindowAggregate: { usedPercent: 63 },
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.sevenDayWindowAggregate).toBeNull();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('defaults an unknown token color to Y and null windows to null', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'token-status.json'),
        JSON.stringify({
          tokens: [
            {
              name: 'bob',
              fiveHourUtilizationPercent: null,
              fiveHourResetSeconds: null,
              sevenDayUtilizationPercent: null,
              sevenDayResetSeconds: null,
              color: 'purple',
              prep: 0,
              hum: 0,
              claudeSubagentCount: 0,
              codexSubagentCount: 0,
            },
          ],
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.tokens[0].color).toBe('Y');
      expect(input.tokens[0].fiveHourUtilizationPercent).toBeNull();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('keeps the red token color written for a subscription-disabled token', () => {
    const dataDir = makeDataDir();
    try {
      fs.writeFileSync(
        path.join(dataDir, 'token-status.json'),
        JSON.stringify({
          tokens: [
            {
              name: 'disabled-one',
              fiveHourUtilizationPercent: 0,
              fiveHourResetSeconds: 0,
              sevenDayUtilizationPercent: 0,
              sevenDayResetSeconds: 0,
              color: 'R',
              prep: 0,
              hum: 0,
              claudeSubagentCount: 0,
              codexSubagentCount: 0,
            },
          ],
          capturedAt: 'x',
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });

      expect(input.tokens[0].color).toBe('R');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('yields an empty token list when the file is absent', () => {
    const dataDir = makeDataDir();
    try {
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: [],
      });
      expect(input.tokens).toEqual([]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('returns zero close event counts when consoleDataOutputDir is not provided', () => {
    const dataDir = makeDataDir();
    try {
      writeProject(dataDir, 'acme', {
        pjcode: 'acme',
        capturedAt: 'x',
        todo: 0,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      });
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
      });
      expect(input.projects[0].closeEventCounts).toEqual({
        h1: 0,
        h3: 0,
        h5: 0,
      });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reads close event counts from consoleDataOutputDir when provided', () => {
    const dataDir = makeDataDir();
    const consoleDir = makeDataDir();
    try {
      writeProject(dataDir, 'acme', {
        pjcode: 'acme',
        capturedAt: 'x',
        todo: 0,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      });
      const nowMs = 1_000_000_000_000;
      fs.mkdirSync(path.join(consoleDir, 'acme'), { recursive: true });
      fs.writeFileSync(
        path.join(consoleDir, 'acme', CLOSE_EVENTS_FILE_NAME),
        JSON.stringify([nowMs - 30 * 60 * 1000]),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
        consoleDataOutputDir: consoleDir,
        nowMs,
      });
      expect(input.projects[0].closeEventCounts).toEqual({
        h1: 1,
        h3: 0,
        h5: 0,
      });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(consoleDir, { recursive: true, force: true });
    }
  });

  it('uses fresher cache data when the cache lastFetchedAt is newer than capturedAt', () => {
    const dataDir = makeDataDir();
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-cache-'));
    try {
      writeProject(dataDir, 'acme', {
        pjcode: 'acme',
        capturedAt: '2026-06-26T12:00:00.000Z',
        assigneeLogin: 'HiromiShikata',
        allIssuesCacheDir: cacheDir,
        todo: 0,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        humanPendingRed: 0,
        humanPendingYellow: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      });
      fs.writeFileSync(
        path.join(cacheDir, 'latest.json'),
        JSON.stringify({
          lastFetchedAt: '2026-06-26T12:05:00.000Z',
          issues: [
            {
              nameWithOwner: 'demo/repo',
              number: 1,
              title: 'Issue 1',
              state: 'OPEN',
              status: 'Awaiting Workspace',
              story: null,
              nextActionDate: null,
              nextActionHour: null,
              estimationMinutes: null,
              dependedIssueUrls: [],
              completionDate50PercentConfidence: null,
              url: 'https://github.com/demo/repo/issues/1',
              assignees: ['HiromiShikata'],
              labels: [],
              org: 'demo',
              repo: 'repo',
              body: '',
              itemId: 'item-1',
              isPr: false,
              isInProgress: false,
              isClosed: false,
              createdAt: '2026-06-13T08:18:45.000Z',
              author: 'someone',
              closingIssueReferenceUrls: [],
              agent: null,
              stateReason: null,
            },
          ],
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
      });
      expect(input.projects[0].row?.ws).toBe(1);
      expect(input.projects[0].rowCapturedAt).toBe('2026-06-26T12:05:00.000Z');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('marks the row as fallback when the cache file is absent', () => {
    const dataDir = makeDataDir();
    try {
      writeProject(dataDir, 'acme', {
        pjcode: 'acme',
        capturedAt: '2026-06-26T12:00:00.000Z',
        assigneeLogin: 'HiromiShikata',
        allIssuesCacheDir: path.join(dataDir, 'nonexistent-cache'),
        todo: 0,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 1,
        dep: 0,
        blocker: 0,
        humanPendingRed: 0,
        humanPendingYellow: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      });
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
      });
      expect(input.projects[0].row?.ws).toBe(1);
      expect(input.projects[0].rowCapturedAt).toBe('2026-06-26T12:00:00.000Z');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('marks the row as fallback when the cache lastFetchedAt is not newer than capturedAt', () => {
    const dataDir = makeDataDir();
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-cache-'));
    try {
      writeProject(dataDir, 'acme', {
        pjcode: 'acme',
        capturedAt: '2026-06-26T12:05:00.000Z',
        assigneeLogin: 'HiromiShikata',
        allIssuesCacheDir: cacheDir,
        todo: 0,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 1,
        dep: 0,
        blocker: 0,
        humanPendingRed: 0,
        humanPendingYellow: 0,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      });
      fs.writeFileSync(
        path.join(cacheDir, 'latest.json'),
        JSON.stringify({
          lastFetchedAt: '2026-06-26T12:00:00.000Z',
          issues: [],
        }),
      );
      const input = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
      });
      expect(input.projects[0].row?.ws).toBe(1);
      expect(input.projects[0].rowCapturedAt).toBe('2026-06-26T12:05:00.000Z');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

describe('buildComposeDashboardInput human pending story colors recomputed from a fresher cache', () => {
  type CacheStoryOption = { id: string; name: string; color: string };
  type CacheIssueFields = {
    number: number;
    status: string;
    story: string;
    storyOptionId: string | null | undefined;
    assignees?: string[];
  };

  const cacheIssue = ({
    number,
    status,
    story,
    storyOptionId,
    assignees = ['HiromiShikata'],
  }: CacheIssueFields) => ({
    nameWithOwner: 'demo/repo',
    number,
    title: `Issue ${number}`,
    state: 'OPEN',
    status,
    story,
    storyOptionId,
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    url: `https://github.com/demo/repo/issues/${number}`,
    assignees,
    labels: [],
    org: 'demo',
    repo: 'repo',
    body: '',
    itemId: `item-${number}`,
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: '2026-06-13T08:18:45.000Z',
    author: 'someone',
    closingIssueReferenceUrls: [],
    agent: null,
    stateReason: null,
  });

  const readHumanPendingFromFresherCache = (
    stories: CacheStoryOption[],
    issues: CacheIssueFields[],
  ) => {
    const dataDir = makeDataDir();
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-cache-'));
    try {
      writeProject(dataDir, 'acme', {
        pjcode: 'acme',
        capturedAt: '2026-06-26T12:00:00.000Z',
        assigneeLogin: 'HiromiShikata',
        allIssuesCacheDir: cacheDir,
        todo: 0,
        qc: 0,
        fail: 0,
        pr: 0,
        ws: 0,
        dep: 0,
        blocker: 0,
        humanPendingRed: 9,
        humanPendingYellow: 9,
        consoleTodoByHumanCount: 0,
        consoleAwaitingOwnerCount: 0,
      });
      fs.writeFileSync(
        path.join(cacheDir, 'latest.json'),
        JSON.stringify({
          lastFetchedAt: '2026-06-26T12:05:00.000Z',
          project: {
            story: {
              stories: stories.map((story) => ({
                ...story,
                description: '',
              })),
            },
          },
          issues: issues.map(cacheIssue),
        }),
      );
      const [project] = buildComposeDashboardInput({
        dashboardDataDir: dataDir,
        projectNames: ['acme'],
      }).projects;
      return {
        rowCapturedAt: project.rowCapturedAt,
        humanPendingRed: project.row?.humanPendingRed,
        humanPendingYellow: project.row?.humanPendingYellow,
      };
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  };

  it('counts pending issues of uniquely named stories under the color of their story', () => {
    expect(
      readHumanPendingFromFresherCache(
        [
          { id: 'opt-red-story', name: 'Red Story', color: 'RED' },
          { id: 'opt-yellow-story', name: 'Yellow Story', color: 'YELLOW' },
          { id: 'opt-blue-story', name: 'Blue Story', color: 'BLUE' },
        ],
        [
          {
            number: 1,
            status: 'Awaiting Owner',
            story: 'Red Story',
            storyOptionId: 'opt-red-story',
          },
          {
            number: 2,
            status: 'Todo by human',
            story: 'Red Story',
            storyOptionId: 'opt-red-story',
          },
          {
            number: 3,
            status: 'Awaiting Owner',
            story: 'Yellow Story',
            storyOptionId: 'opt-yellow-story',
          },
          {
            number: 4,
            status: 'Todo by human',
            story: 'Blue Story',
            storyOptionId: 'opt-blue-story',
          },
          {
            number: 5,
            status: 'Preparation',
            story: 'Blue Story',
            storyOptionId: 'opt-blue-story',
          },
        ],
      ),
    ).toEqual({
      rowCapturedAt: '2026-06-26T12:05:00.000Z',
      humanPendingRed: 2,
      humanPendingYellow: 1,
    });
  });

  it('counts pending issues of two same-named stories under the color of the option each issue references', () => {
    expect(
      readHumanPendingFromFresherCache(
        [
          { id: 'opt-duplicate-red', name: 'Duplicate Story', color: 'RED' },
          { id: 'opt-duplicate-blue', name: 'Duplicate Story', color: 'BLUE' },
        ],
        [
          {
            number: 1,
            status: 'Awaiting Owner',
            story: 'Duplicate Story',
            storyOptionId: 'opt-duplicate-red',
          },
          {
            number: 2,
            status: 'Awaiting Owner',
            story: 'Duplicate Story',
            storyOptionId: 'opt-duplicate-blue',
          },
          {
            number: 3,
            status: 'Todo by human',
            story: 'Duplicate Story',
            storyOptionId: 'opt-duplicate-blue',
          },
        ],
      ),
    ).toEqual({
      rowCapturedAt: '2026-06-26T12:05:00.000Z',
      humanPendingRed: 1,
      humanPendingYellow: 0,
    });
  });

  it('counts only pending issues assigned to the row assignee in the recomputed red and yellow counts', () => {
    expect(
      readHumanPendingFromFresherCache(
        [
          { id: 'opt-red-story', name: 'Red Story', color: 'RED' },
          { id: 'opt-yellow-story', name: 'Yellow Story', color: 'YELLOW' },
        ],
        [
          {
            number: 1,
            status: 'Awaiting Owner',
            story: 'Red Story',
            storyOptionId: 'opt-red-story',
          },
          {
            number: 2,
            status: 'Todo by human',
            story: 'Yellow Story',
            storyOptionId: 'opt-yellow-story',
          },
          {
            number: 3,
            status: 'Awaiting Owner',
            story: 'Red Story',
            storyOptionId: 'opt-red-story',
            assignees: ['other-user'],
          },
          {
            number: 4,
            status: 'Todo by human',
            story: 'Yellow Story',
            storyOptionId: 'opt-yellow-story',
            assignees: ['other-user'],
          },
          {
            number: 5,
            status: 'Awaiting Owner',
            story: 'Red Story',
            storyOptionId: 'opt-red-story',
            assignees: [],
          },
        ],
      ),
    ).toEqual({
      rowCapturedAt: '2026-06-26T12:05:00.000Z',
      humanPendingRed: 1,
      humanPendingYellow: 1,
    });
  });

  it.each([
    { storyOptionIdDescription: 'null', storyOptionId: null },
    { storyOptionIdDescription: 'absent', storyOptionId: undefined },
  ])(
    'never counts a pending issue whose story option id is $storyOptionIdDescription even when its story name has a color',
    ({ storyOptionId }) => {
      expect(
        readHumanPendingFromFresherCache(
          [
            { id: 'opt-red-story', name: 'Red Story', color: 'RED' },
            { id: 'opt-blue-story', name: 'Blue Story', color: 'BLUE' },
          ],
          [
            {
              number: 1,
              status: 'Awaiting Owner',
              story: 'Red Story',
              storyOptionId,
            },
            {
              number: 2,
              status: 'Todo by human',
              story: 'Blue Story',
              storyOptionId,
            },
          ],
        ),
      ).toEqual({
        rowCapturedAt: '2026-06-26T12:05:00.000Z',
        humanPendingRed: 0,
        humanPendingYellow: 0,
      });
    },
  );
});

describe('buildComposeDashboardInput display labels for colliding project names', () => {
  it('gives each project a distinct display label derived from the whole configured list', () => {
    const dataDir = makeDataDir();
    try {
      const input = buildComposeDashboardInput({
        projectNames: ['acme', 'acmetools', 'globex'],
        dashboardDataDir: dataDir,
        nowMs: 0,
      });
      expect(input.projects.map((project) => project.code)).toEqual([
        'ac',
        'at',
        'gl',
      ]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('parseTdpmCacheData date fields of the cached issues', () => {
  it('reads every date field of a cached issue as a Date', () => {
    const cacheData = parseTdpmCacheData({
      lastFetchedAt: '2026-06-26T12:05:00.000Z',
      project: { story: { stories: [] } },
      issues: [
        {
          nameWithOwner: 'o/r',
          url: 'https://github.com/o/r/issues/1',
          title: 't',
          number: 1,
          createdAt: '2026-07-01T00:00:00.000Z',
          updatedAt: '2026-07-06T00:00:00.000Z',
          nextActionDate: '2026-12-02T00:00:00.000Z',
          completionDate50PercentConfidence: '2026-12-03T00:00:00.000Z',
          lastCommentUpdatedAt: '2026-11-30T12:34:56.000Z',
        },
      ],
    });

    expect(cacheData?.issues[0]).toMatchObject({
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
      updatedAt: new Date('2026-07-06T00:00:00.000Z'),
      nextActionDate: new Date('2026-12-02T00:00:00.000Z'),
      completionDate50PercentConfidence: new Date('2026-12-03T00:00:00.000Z'),
      lastCommentUpdatedAt: new Date('2026-11-30T12:34:56.000Z'),
    });
  });
});
