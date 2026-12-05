import {
  consoleTimeTrackingSelectionApply,
  type ConsoleTimeTrackingSelection,
  type ConsoleTimeTrackingSelectionApplyInput,
  type ConsoleTimeTrackingSettings,
} from './ConsoleTimeTrackingSelectionApplyUseCase';

describe('consoleTimeTrackingSelectionApply', () => {
  const previousSelection: ConsoleTimeTrackingSelection = {
    project: 'alpha',
    activity: 'work',
    since: '2026-12-04T00:00:00.000Z',
  };
  const baseSettings: ConsoleTimeTrackingSettings = {
    timerMode: false,
    projectMinutes: { alpha: 7, beta: 8, gamma: 9 },
  };

  type TableCase = {
    name: string;
    input: ConsoleTimeTrackingSelectionApplyInput;
    expected: {
      timerMode: boolean;
      projectMinutes: Record<string, number>;
      lastAppliedSelection: ConsoleTimeTrackingSelection | null;
    };
  };

  const cases: TableCase[] = [
    {
      name: 'work selection for a configured project',
      input: {
        selection: {
          project: 'beta',
          activity: 'work',
          since: '2026-12-04T01:00:00.000Z',
        },
        previousSelection,
        configuredPjcodes: ['alpha', 'beta', 'gamma'],
        unchangedPjcodes: ['gamma'],
        settings: baseSettings,
      },
      expected: {
        timerMode: true,
        projectMinutes: { alpha: 0, beta: 1, gamma: 9 },
        lastAppliedSelection: {
          project: 'beta',
          activity: 'work',
          since: '2026-12-04T01:00:00.000Z',
        },
      },
    },
    {
      name: 'work selection for an unconfigured project',
      input: {
        selection: {
          project: 'delta',
          activity: 'work',
          since: '2026-12-04T02:00:00.000Z',
        },
        previousSelection,
        configuredPjcodes: ['alpha', 'beta', 'gamma'],
        unchangedPjcodes: ['gamma'],
        settings: {
          timerMode: true,
          projectMinutes: { alpha: 7, beta: 8, gamma: 9 },
        },
      },
      expected: {
        timerMode: true,
        projectMinutes: { alpha: 7, beta: 8, gamma: 9 },
        lastAppliedSelection: {
          project: 'delta',
          activity: 'work',
          since: '2026-12-04T02:00:00.000Z',
        },
      },
    },
    {
      name: 'meeting selection for a configured non-exempt project',
      input: {
        selection: {
          project: 'alpha',
          activity: 'meeting',
          since: '2026-12-04T03:00:00.000Z',
        },
        previousSelection,
        configuredPjcodes: ['alpha', 'beta', 'gamma'],
        unchangedPjcodes: ['gamma'],
        settings: {
          timerMode: true,
          projectMinutes: { alpha: 1, beta: 0, gamma: 9 },
        },
      },
      expected: {
        timerMode: false,
        projectMinutes: { alpha: 0, beta: 0, gamma: 9 },
        lastAppliedSelection: {
          project: 'alpha',
          activity: 'meeting',
          since: '2026-12-04T03:00:00.000Z',
        },
      },
    },
    {
      name: 'selection cleared after work',
      input: {
        selection: null,
        previousSelection,
        configuredPjcodes: ['alpha', 'beta', 'gamma'],
        unchangedPjcodes: ['gamma'],
        settings: {
          timerMode: true,
          projectMinutes: { alpha: 1, beta: 0, gamma: 9 },
        },
      },
      expected: {
        timerMode: false,
        projectMinutes: { alpha: 0, beta: 0, gamma: 9 },
        lastAppliedSelection: null,
      },
    },
    {
      name: 'selection is initially empty',
      input: {
        selection: null,
        previousSelection: null,
        configuredPjcodes: ['alpha', 'beta', 'gamma'],
        unchangedPjcodes: ['gamma'],
        settings: {
          timerMode: true,
          projectMinutes: { alpha: 7, beta: 8, gamma: 9 },
        },
      },
      expected: {
        timerMode: false,
        projectMinutes: { alpha: 7, beta: 8, gamma: 9 },
        lastAppliedSelection: null,
      },
    },
  ];

  it.each(cases)('applies $name', ({ input, expected }) => {
    expect(consoleTimeTrackingSelectionApply(input)).toEqual(expected);
  });

  it('does not change settings when the selection is unchanged', () => {
    const input: ConsoleTimeTrackingSelectionApplyInput = {
      selection: previousSelection,
      previousSelection,
      configuredPjcodes: ['alpha', 'beta', 'gamma'],
      unchangedPjcodes: ['gamma'],
      settings: baseSettings,
    };

    expect(consoleTimeTrackingSelectionApply(input)).toEqual({
      timerMode: false,
      projectMinutes: { alpha: 7, beta: 8, gamma: 9 },
      lastAppliedSelection: previousSelection,
    });
  });

  it('keeps every project setting when the work selection is an exempt project', () => {
    const input: ConsoleTimeTrackingSelectionApplyInput = {
      selection: {
        project: 'gamma',
        activity: 'work',
        since: '2026-12-04T05:00:00.000Z',
      },
      previousSelection,
      configuredPjcodes: ['alpha', 'beta', 'gamma'],
      unchangedPjcodes: ['gamma'],
      settings: baseSettings,
    };

    expect(consoleTimeTrackingSelectionApply(input)).toEqual({
      timerMode: false,
      projectMinutes: { alpha: 7, beta: 8, gamma: 9 },
      lastAppliedSelection: {
        project: 'gamma',
        activity: 'work',
        since: '2026-12-04T05:00:00.000Z',
      },
    });
  });

  it('uses the projects configured at application time', () => {
    const input: ConsoleTimeTrackingSelectionApplyInput = {
      selection: {
        project: 'beta',
        activity: 'work',
        since: '2026-12-04T04:00:00.000Z',
      },
      previousSelection,
      configuredPjcodes: ['beta'],
      unchangedPjcodes: [],
      settings: baseSettings,
    };

    expect(consoleTimeTrackingSelectionApply(input)).toEqual({
      timerMode: true,
      projectMinutes: { alpha: 7, beta: 1, gamma: 9 },
      lastAppliedSelection: {
        project: 'beta',
        activity: 'work',
        since: '2026-12-04T04:00:00.000Z',
      },
    });
  });

  it('always disables timer mode for a meeting on an unchanged project', () => {
    expect(
      consoleTimeTrackingSelectionApply({
        selection: {
          project: 'gamma',
          activity: 'meeting',
          since: '2026-12-04T05:00:00.000Z',
        },
        previousSelection,
        configuredPjcodes: ['alpha', 'beta', 'gamma'],
        unchangedPjcodes: ['gamma'],
        settings: {
          timerMode: true,
          projectMinutes: { alpha: 0, beta: 1, gamma: 9 },
        },
      }),
    ).toEqual({
      timerMode: false,
      projectMinutes: { alpha: 0, beta: 1, gamma: 9 },
      lastAppliedSelection: {
        project: 'gamma',
        activity: 'meeting',
        since: '2026-12-04T05:00:00.000Z',
      },
    });
  });

  it('always disables timer mode for a meeting on an unconfigured project', () => {
    expect(
      consoleTimeTrackingSelectionApply({
        selection: {
          project: 'delta',
          activity: 'meeting',
          since: '2026-12-04T06:00:00.000Z',
        },
        previousSelection,
        configuredPjcodes: ['alpha', 'beta', 'gamma'],
        unchangedPjcodes: ['gamma'],
        settings: {
          timerMode: true,
          projectMinutes: { alpha: 0, beta: 1, gamma: 9 },
        },
      }),
    ).toEqual({
      timerMode: false,
      projectMinutes: { alpha: 0, beta: 1, gamma: 9 },
      lastAppliedSelection: {
        project: 'delta',
        activity: 'meeting',
        since: '2026-12-04T06:00:00.000Z',
      },
    });
  });
});
