import {
  type ConsoleDisplaySurface,
  type ConsoleDisplayTiming,
  type ConsoleDisplayTimingOrigin,
  createConsoleDisplayTimingRecorder,
} from './consoleDisplayTiming';

type RecorderStep =
  | {
      atMs: number;
      kind: 'started';
      surface: ConsoleDisplaySurface;
      origin: ConsoleDisplayTimingOrigin;
      startedAtMs: number;
    }
  | { atMs: number; kind: 'shown'; surface: ConsoleDisplaySurface }
  | { atMs: number; kind: 'hiddenChanged'; hidden: boolean }
  | { atMs: number; kind: 'left' }
  | { atMs: number; kind: 'online'; online: boolean };

const runSteps = (steps: RecorderStep[]): ConsoleDisplayTiming[] => {
  const records: ConsoleDisplayTiming[] = [];
  let nowMs = 0;
  let online = true;
  const recorder = createConsoleDisplayTimingRecorder({
    nowMs: () => nowMs,
    isOnline: () => online,
    record: (timing) => {
      records.push(timing);
    },
  });
  for (const step of steps) {
    nowMs = step.atMs;
    switch (step.kind) {
      case 'started':
        recorder.started(step.surface, step.origin, step.startedAtMs);
        break;
      case 'shown':
        recorder.shown(step.surface);
        break;
      case 'hiddenChanged':
        recorder.hiddenChanged(step.hidden);
        break;
      case 'left':
        recorder.left();
        break;
      case 'online':
        online = step.online;
        break;
    }
  }
  return records;
};

const sortByKey = (timings: ConsoleDisplayTiming[]): ConsoleDisplayTiming[] =>
  [...timings].sort((a, b) =>
    `${a.surface}|${a.origin}|${a.outcome}`.localeCompare(
      `${b.surface}|${b.origin}|${b.outcome}`,
    ),
  );

describe('createConsoleDisplayTimingRecorder', () => {
  it.each([
    {
      name: 'a shown surface records one timing with elapsed time and no hidden time',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        { atMs: 120, kind: 'shown', surface: 'list' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'shown',
          elapsedMs: 120,
          hiddenMs: 0,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'a second shown for the same start records nothing more',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        { atMs: 120, kind: 'shown', surface: 'list' },
        { atMs: 200, kind: 'shown', surface: 'list' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'shown',
          elapsedMs: 120,
          hiddenMs: 0,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'a shown for a surface that was never started is ignored',
      steps: [
        { atMs: 50, kind: 'shown', surface: 'detail_body' },
      ] satisfies RecorderStep[],
      expected: [] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'left with no pending start records nothing',
      steps: [{ atMs: 10, kind: 'left' }] satisfies RecorderStep[],
      expected: [] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'a shown after the start was already left is ignored',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        { atMs: 50, kind: 'left' },
        { atMs: 80, kind: 'shown', surface: 'list' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'left_before_shown',
          elapsedMs: 50,
          hiddenMs: 0,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'detail body and comments left on an error view are never recorded as shown',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'detail_body',
          origin: 'row_press',
          startedAtMs: 0,
        },
        {
          atMs: 0,
          kind: 'started',
          surface: 'detail_comments',
          origin: 'row_press',
          startedAtMs: 0,
        },
        { atMs: 80, kind: 'left' },
        { atMs: 100, kind: 'shown', surface: 'detail_body' },
        { atMs: 100, kind: 'shown', surface: 'detail_comments' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'detail_body',
          origin: 'row_press',
          outcome: 'left_before_shown',
          elapsedMs: 80,
          hiddenMs: 0,
          online: true,
        },
        {
          surface: 'detail_comments',
          origin: 'row_press',
          outcome: 'left_before_shown',
          elapsedMs: 80,
          hiddenMs: 0,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'left records each start not yet shown and skips the shown one',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        {
          atMs: 10,
          kind: 'started',
          surface: 'detail_body',
          origin: 'row_press',
          startedAtMs: 10,
        },
        { atMs: 60, kind: 'shown', surface: 'list' },
        { atMs: 100, kind: 'left' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'shown',
          elapsedMs: 60,
          hiddenMs: 0,
          online: true,
        },
        {
          surface: 'detail_body',
          origin: 'row_press',
          outcome: 'left_before_shown',
          elapsedMs: 90,
          hiddenMs: 0,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'a new start on a surface still pending records the earlier start as left_before_shown',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        {
          atMs: 300,
          kind: 'started',
          surface: 'list',
          origin: 'row_press',
          startedAtMs: 300,
        },
        { atMs: 350, kind: 'shown', surface: 'list' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'left_before_shown',
          elapsedMs: 300,
          hiddenMs: 0,
          online: true,
        },
        {
          surface: 'list',
          origin: 'row_press',
          outcome: 'shown',
          elapsedMs: 50,
          hiddenMs: 0,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'hidden time adds up over two hidden and visible round trips',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'detail_comments',
          origin: 'row_press',
          startedAtMs: 0,
        },
        { atMs: 100, kind: 'hiddenChanged', hidden: true },
        { atMs: 150, kind: 'hiddenChanged', hidden: false },
        { atMs: 300, kind: 'hiddenChanged', hidden: true },
        { atMs: 340, kind: 'hiddenChanged', hidden: false },
        { atMs: 500, kind: 'shown', surface: 'detail_comments' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'detail_comments',
          origin: 'row_press',
          outcome: 'shown',
          elapsedMs: 500,
          hiddenMs: 90,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'a surface left while hidden counts the hidden time up to the left',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        { atMs: 200, kind: 'hiddenChanged', hidden: true },
        { atMs: 700, kind: 'left' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'left_before_shown',
          elapsedMs: 700,
          hiddenMs: 500,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'hidden time before the start is not counted',
      steps: [
        { atMs: 10, kind: 'hiddenChanged', hidden: true },
        {
          atMs: 50,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 50,
        },
        { atMs: 80, kind: 'hiddenChanged', hidden: false },
        { atMs: 90, kind: 'shown', surface: 'list' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'shown',
          elapsedMs: 40,
          hiddenMs: 30,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'elapsed time rounds down when the fraction is below one half',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        { atMs: 120.4, kind: 'shown', surface: 'list' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'shown',
          elapsedMs: 120,
          hiddenMs: 0,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'elapsed time rounds up when the fraction is above one half',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        { atMs: 120.6, kind: 'shown', surface: 'list' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'shown',
          elapsedMs: 121,
          hiddenMs: 0,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'online is the value read when the surface is shown, not at the start',
      steps: [
        { atMs: 0, kind: 'online', online: false },
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        { atMs: 50, kind: 'online', online: true },
        { atMs: 100, kind: 'shown', surface: 'list' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'shown',
          elapsedMs: 100,
          hiddenMs: 0,
          online: true,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
    {
      name: 'online false at the moment the surface is shown is recorded as false',
      steps: [
        {
          atMs: 0,
          kind: 'started',
          surface: 'list',
          origin: 'page_open',
          startedAtMs: 0,
        },
        { atMs: 50, kind: 'online', online: false },
        { atMs: 100, kind: 'shown', surface: 'list' },
      ] satisfies RecorderStep[],
      expected: [
        {
          surface: 'list',
          origin: 'page_open',
          outcome: 'shown',
          elapsedMs: 100,
          hiddenMs: 0,
          online: false,
        },
      ] satisfies ConsoleDisplayTiming[],
    },
  ])('$name', ({ steps, expected }) => {
    expect(sortByKey(runSteps(steps))).toEqual(sortByKey(expected));
  });
});
