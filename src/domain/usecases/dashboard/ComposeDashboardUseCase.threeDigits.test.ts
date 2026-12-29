import { CodexSevenDayWindowStatus } from './CodexSevenDayWindowUseCase';
import {
  formatCodexTokenRowLine,
  formatProjectHeaderLine,
  formatProjectRowLine,
  formatProjectTotalLine,
  formatTokenRowLine,
  formatTokenSectionHeaderLine,
  formatTokenSessionTotalLine,
  PROJECT_ROW_WIDTH_BUDGET,
} from './ComposeDashboardUseCase';
import { DashboardRow } from './GenerateDashboardRowUseCase';
import { TokenStatus } from './GenerateTokenStatusUseCase';

const projectRow = (overrides: Partial<DashboardRow>): DashboardRow => ({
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
  ...overrides,
});

const tokenStatus = (overrides: Partial<TokenStatus>): TokenStatus => ({
  name: 'alpha',
  fiveHourUtilizationPercent: 0,
  fiveHourResetSeconds: 0,
  sevenDayUtilizationPercent: 0,
  sevenDayResetSeconds: 0,
  color: 'G',
  prep: 0,
  hum: 0,
  claudeSubagentCount: 0,
  codexSubagentCount: 0,
  ...overrides,
});

const displayWidth = (value: string): number =>
  [...value].reduce(
    (width, character) =>
      width + (/\p{Extended_Pictographic}/u.test(character) ? 2 : 1),
    0,
  );

const rightEdgeOf = (line: string, value: string): number => {
  const index = line.indexOf(value);
  return displayWidth(line.slice(0, index + value.length));
};

const projectCases = [
  [0, '🟢ac  0  0  0   0  0  0  0  0  0  0  0'],
  [7, '🟢ac  0  0  0   7  0  0  0  0  0  0  0'],
  [52, '🟢ac  0  0  0  52  0  0  0  0  0  0  0'],
  [99, '🟢ac  0  0  0  99  0  0  0  0  0  0  0'],
  [100, '🟢ac  0  0  0 100  0  0  0  0  0  0  0'],
  [999, '🟢ac  0  0  0 999  0  0  0  0  0  0  0'],
  [1000, '🟢ac  0  0  0 999  0  0  0  0  0  0  0'],
] as const;

const projectTotalCases = [
  [0, '      0  0  0   0  0  0  0  0  0  0  0'],
  [7, '      0  0  0   7  0  0  0  0  0  0  0'],
  [52, '      0  0  0  52  0  0  0  0  0  0  0'],
  [99, '      0  0  0  99  0  0  0  0  0  0  0'],
  [100, '      0  0  0 100  0  0  0  0  0  0  0'],
  [999, '      0  0  0 999  0  0  0  0  0  0  0'],
  [1000, '      0  0  0 999  0  0  0  0  0  0  0'],
] as const;

describe('three-digit project preparation layout', () => {
  it.each(projectCases)('renders project pp boundary %d', (prep, expected) => {
    expect(
      formatProjectRowLine({
        code: 'ac',
        row: projectRow({ pr: prep }),
        closeEventCounts: { h1: 0, h3: 0, h5: 0 },
      }),
    ).toBe(expected);
  });

  it('renders the project header and total with the pp right edge at 16', () => {
    expect(formatProjectHeaderLine()).toBe(
      '  pj td ao fl  pp ws dp 🔴 🟡 1h 3h 5h',
    );
  });

  it.each(projectTotalCases)(
    'renders project total pp boundary %d',
    (prep, expected) => {
      expect(
        formatProjectTotalLine([
          {
            code: 'ac',
            row: projectRow({ pr: prep }),
            closeEventCounts: { h1: 0, h3: 0, h5: 0 },
          },
        ]),
      ).toBe(expected);
    },
  );

  it('keeps the row without values and the project width budget', () => {
    const row = formatProjectRowLine({
      code: 'in',
      row: null,
      closeEventCounts: { h1: 0, h3: 0, h5: 0 },
    });
    expect(row).toBe('  in -- -- --  -- -- -- -- --  0  0  0');
    expect([...row].length).toBeLessThanOrEqual(PROJECT_ROW_WIDTH_BUDGET);
  });

  it('aligns the project pp right edge and keeps every project line within 40 columns', () => {
    const header = formatProjectHeaderLine();
    const row = formatProjectRowLine({
      code: 'ac',
      row: projectRow({ pr: 999 }),
      closeEventCounts: { h1: 999, h3: 999, h5: 999 },
    });
    expect(rightEdgeOf(header, 'pp')).toBe(16);
    expect(rightEdgeOf(row, '999')).toBe(16);
    expect(displayWidth(header)).toBeLessThanOrEqual(40);
    expect(displayWidth(row)).toBeLessThanOrEqual(40);
  });
});

const tokenCases = [
  [0, 9, 9, '🟢ha  0 0d00h00   0 0   9   9'],
  [7, 99, 99, '🟢ha  0 0d00h00   7 0  99  99'],
  [52, 100, 100, '🟢ha  0 0d00h00  52 0 100 100'],
  [99, 999, 999, '🟢ha  0 0d00h00  99 0 999 999'],
  [100, 1000, 1000, '🟢ha  0 0d00h00 100 0 999 999'],
  [999, 1000, 1000, '🟢ha  0 0d00h00 999 0 999 999'],
  [1000, 1000, 1000, '🟢ha  0 0d00h00 999 0 999 999'],
] as const;

const totalCases = [
  [0, ' '.repeat(18) + '0 0   0   0'],
  [7, ' '.repeat(18) + '7 0   0   0'],
  [52, ' '.repeat(17) + '52 0   0   0'],
  [99, ' '.repeat(17) + '99 0   0   0'],
  [100, ' '.repeat(16) + '100 0   0   0'],
  [999, ' '.repeat(16) + '999 0   0   0'],
  [1000, ' '.repeat(16) + '999 0   0   0'],
] as const;

const subagentTotalCases = [
  [9, ' '.repeat(16) + '  0 0   9   9'],
  [99, ' '.repeat(16) + '  0 0  99  99'],
  [100, ' '.repeat(16) + '  0 0 100 100'],
  [999, ' '.repeat(16) + '  0 0 999 999'],
  [1000, ' '.repeat(16) + '  0 0 999 999'],
] as const;

const codexCases = [
  [0, '🟢cx 40 6d13h31   0 - 0m'],
  [7, '🟢cx 40 6d13h31   7 - 0m'],
  [52, '🟢cx 40 6d13h31  52 - 0m'],
  [99, '🟢cx 40 6d13h31  99 - 0m'],
  [100, '🟢cx 40 6d13h31 100 - 0m'],
  [999, '🟢cx 40 6d13h31 999 - 0m'],
  [1000, '🟢cx 40 6d13h31 999 - 0m'],
] as const;

const codexWindow: CodexSevenDayWindowStatus = {
  codexHome: '.codex',
  state: 'observed',
  usedPercent: 40,
  resetsAtEpochSeconds:
    Date.UTC(2026, 10, 18, 2, 20, 0) / 1000 + 6 * 86400 + 13 * 3600 + 31 * 60,
  capturedAt: '2026-11-18T02:20:00.000Z',
  errorMessage: null,
};

describe('three-digit token preparation and subagent layout', () => {
  it('renders the token header with all three-digit columns', () => {
    expect(formatTokenSectionHeaderLine()).toBe(
      '     7d   reset  pp h  sa  sx',
    );
  });

  it.each(tokenCases)(
    'renders token pp %d, sa %d and sx %d at their boundaries',
    (prep, sa, sx, expected) => {
      expect(
        formatTokenRowLine(
          tokenStatus({
            prep,
            claudeSubagentCount: sa,
            codexSubagentCount: sx,
          }),
        ),
      ).toBe(expected);
    },
  );

  it.each(totalCases)(
    'renders token total pp boundary %d',
    (prep, expected) => {
      expect(formatTokenSessionTotalLine([tokenStatus({ prep })], 0)).toBe(
        expected,
      );
    },
  );

  it.each(subagentTotalCases)(
    'renders token total sa and sx boundary %d',
    (count, expected) => {
      expect(
        formatTokenSessionTotalLine(
          [
            tokenStatus({
              claudeSubagentCount: count,
              codexSubagentCount: count,
            }),
          ],
          0,
        ),
      ).toBe(expected);
    },
  );

  it.each(codexCases)('renders Codex pp boundary %d', (prep, expected) => {
    expect(
      formatCodexTokenRowLine(codexWindow, {
        nowMs: Date.UTC(2026, 10, 18, 2, 20, 0),
        runningCodexWorkerCount: prep,
      }),
    ).toBe(expected);
  });

  it('right-aligns unknown subagent values in token rows', () => {
    expect(
      formatTokenRowLine(
        tokenStatus({ claudeSubagentCount: null, codexSubagentCount: null }),
      ),
    ).toBe('🟢ha  0 0d00h00   0 0   -   -');
  });

  it('aligns token pp, h, sa and sx right edges and keeps the widest line within 40 columns', () => {
    const header = formatTokenSectionHeaderLine();
    const row = formatTokenRowLine(
      tokenStatus({
        prep: 999,
        hum: 0,
        claudeSubagentCount: 999,
        codexSubagentCount: 999,
      }),
    );
    expect(rightEdgeOf(header, 'pp')).toBe(19);
    expect(rightEdgeOf(header, 'h')).toBe(21);
    expect(rightEdgeOf(header, 'sa')).toBe(25);
    expect(rightEdgeOf(header, 'sx')).toBe(29);
    expect(rightEdgeOf(row, '999')).toBe(19);
    expect(displayWidth(row)).toBeLessThanOrEqual(40);
  });

  it('sums uncapped token values before capping every total column', () => {
    expect(
      formatTokenSessionTotalLine(
        [
          tokenStatus({
            prep: 1000,
            claudeSubagentCount: 700,
            codexSubagentCount: 700,
          }),
          tokenStatus({
            prep: 500,
            claudeSubagentCount: 400,
            codexSubagentCount: 400,
          }),
        ],
        600,
      ),
    ).toBe(' '.repeat(16) + '999 0 999 999');
  });

  it('right-aligns unknown subagent totals and keeps all token columns', () => {
    expect(
      formatTokenSessionTotalLine(
        [tokenStatus({ claudeSubagentCount: null, codexSubagentCount: null })],
        0,
      ),
    ).toBe(' '.repeat(16) + '  0 0   -   -');
  });
});
