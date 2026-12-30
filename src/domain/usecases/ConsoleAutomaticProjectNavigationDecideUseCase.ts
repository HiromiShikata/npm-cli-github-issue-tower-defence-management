export const DEFAULT_TIMER_MINUTES = 15;

export const CONSOLE_OWNER_ACTED_TAB_NAMES = ['todo-by-human', 'prs'] as const;

export const isConsoleOwnerActedOnTab = (tabName: string): boolean =>
  CONSOLE_OWNER_ACTED_TAB_NAMES.some(
    (ownerActedTabName) => ownerActedTabName === tabName,
  );

export const findNextPjcodeWithMinutes = (
  pjcodes: string[],
  currentPjcode: string | null,
  projectMinutes: Record<string, number>,
  projectTodoByHumanCounts: Record<string, number>,
  projectAwaitingOwnerCounts: Record<string, number>,
  projectErrors: Record<string, string> = {},
): string | null => {
  if (pjcodes.length === 0) {
    return null;
  }
  const currentIndex =
    currentPjcode !== null ? pjcodes.indexOf(currentPjcode) : -1;
  const startIndex =
    currentIndex === -1 ? 0 : (currentIndex + 1) % pjcodes.length;
  const count = currentIndex === -1 ? pjcodes.length : pjcodes.length - 1;
  for (let i = 0; i < count; i++) {
    const index = (startIndex + i) % pjcodes.length;
    const pjcode = pjcodes[index];
    if (projectErrors[pjcode] !== undefined) continue;
    if (
      (projectMinutes[pjcode] ?? DEFAULT_TIMER_MINUTES) > 0 &&
      ((projectTodoByHumanCounts[pjcode] ?? 0) > 0 ||
        (projectAwaitingOwnerCounts[pjcode] ?? 0) > 0)
    ) {
      return pjcode;
    }
  }
  return null;
};

export const consoleTimerModeTurnedOnDetect = (
  previousTimerMode: boolean,
  currentTimerMode: boolean,
): boolean => !previousTimerMode && currentTimerMode;

export type ConsoleAutomaticProjectNavigationWithholdDecideInput = {
  timerModeJustTurnedOn: boolean;
  navigationWithheld: boolean;
  actionNewlyEnqueued: boolean;
  projectChangedByOwner: boolean;
};

export const consoleAutomaticProjectNavigationWithholdDecide = (
  input: ConsoleAutomaticProjectNavigationWithholdDecideInput,
): boolean => {
  if (input.timerModeJustTurnedOn) {
    return true;
  }
  if (
    input.navigationWithheld &&
    (input.actionNewlyEnqueued || input.projectChangedByOwner)
  ) {
    return false;
  }
  return input.navigationWithheld;
};

export type ConsoleAutomaticProjectNavigationDecideInput = {
  navigationWithheld?: boolean;
  actionNewlyEnqueued: boolean;
  timerElapsed: boolean;
  remainingCountIsZero: boolean;
  snapshotsReady: boolean;
  explicitlySelectedPjcodeMatchesCurrent: boolean;
  taskOpen?: boolean;
  dialogOpen?: boolean;
  aProjectGainedRemainingMinutesSinceTheCurrentProjectWasLastEvaluated?: boolean;
  pjcode: string;
  pjcodes: string[];
  projectMinutes: Record<string, number>;
  skipCount: number;
  evaluatedPjcode: string | null;
  projectTodoByHumanCounts: Record<string, number>;
  projectAwaitingOwnerCounts: Record<string, number>;
  projectErrors?: Record<string, string>;
};

export type ConsoleAutomaticProjectNavigationDecideResult = {
  targetPjcode: string | null;
  nextSkipCount: number;
  nextEvaluatedPjcode: string | null;
};

export const consoleAutomaticProjectNavigationDecide = (
  input: ConsoleAutomaticProjectNavigationDecideInput,
): ConsoleAutomaticProjectNavigationDecideResult => {
  if (input.navigationWithheld) {
    return {
      targetPjcode: null,
      nextSkipCount: input.skipCount,
      nextEvaluatedPjcode: input.evaluatedPjcode,
    };
  }
  if (input.actionNewlyEnqueued && input.timerElapsed && !input.dialogOpen) {
    return {
      targetPjcode: findNextPjcodeWithMinutes(
        input.pjcodes,
        input.pjcode,
        input.projectMinutes,
        input.projectTodoByHumanCounts,
        input.projectAwaitingOwnerCounts,
        input.projectErrors,
      ),
      nextSkipCount: input.skipCount,
      nextEvaluatedPjcode: input.evaluatedPjcode,
    };
  }

  const unchanged: ConsoleAutomaticProjectNavigationDecideResult = {
    targetPjcode: null,
    nextSkipCount: input.skipCount,
    nextEvaluatedPjcode: input.evaluatedPjcode,
  };

  if (!input.snapshotsReady) {
    return unchanged;
  }
  const currentProjectHasPositiveMinutes =
    (input.projectMinutes[input.pjcode] ?? DEFAULT_TIMER_MINUTES) > 0;
  if (
    input.evaluatedPjcode === input.pjcode &&
    !input.aProjectGainedRemainingMinutesSinceTheCurrentProjectWasLastEvaluated &&
    !input.explicitlySelectedPjcodeMatchesCurrent &&
    currentProjectHasPositiveMinutes
  ) {
    return unchanged;
  }

  if (currentProjectHasPositiveMinutes && !input.remainingCountIsZero) {
    return { targetPjcode: null, nextSkipCount: 0, nextEvaluatedPjcode: null };
  }
  if (input.taskOpen || input.dialogOpen) {
    return unchanged;
  }
  if (input.pjcodes.length === 0) {
    return unchanged;
  }

  const pjcodesWithMinutes = input.pjcodes.filter(
    (code) =>
      (input.projectMinutes[code] ?? DEFAULT_TIMER_MINUTES) > 0 &&
      input.projectErrors?.[code] === undefined &&
      ((input.projectTodoByHumanCounts[code] ?? 0) > 0 ||
        (input.projectAwaitingOwnerCounts[code] ?? 0) > 0),
  );
  const otherPjcodesWithMinutesCount = pjcodesWithMinutes.filter(
    (code) => code !== input.pjcode,
  ).length;
  const skipCountForThisReEvaluation =
    (input.evaluatedPjcode === input.pjcode &&
      input.aProjectGainedRemainingMinutesSinceTheCurrentProjectWasLastEvaluated) ||
    input.explicitlySelectedPjcodeMatchesCurrent
      ? 0
      : input.skipCount;

  if (skipCountForThisReEvaluation >= otherPjcodesWithMinutesCount) {
    return {
      targetPjcode: null,
      nextSkipCount: 0,
      nextEvaluatedPjcode: input.pjcode,
    };
  }

  const nextPjcode = findNextPjcodeWithMinutes(
    input.pjcodes,
    input.pjcode,
    input.projectMinutes,
    input.projectTodoByHumanCounts,
    input.projectAwaitingOwnerCounts,
    input.projectErrors,
  );
  if (nextPjcode !== null) {
    return {
      targetPjcode: nextPjcode,
      nextSkipCount: skipCountForThisReEvaluation + 1,
      nextEvaluatedPjcode: input.pjcode,
    };
  }
  return {
    targetPjcode: null,
    nextSkipCount: 0,
    nextEvaluatedPjcode: input.pjcode,
  };
};

export type ConsoleAutomaticProjectNavigationTargetTab =
  'todo-by-human' | 'prs';

export const consoleAutomaticProjectNavigationTargetTabDecide = (
  targetPjcode: string,
  projectTodoByHumanCounts: Record<string, number>,
): ConsoleAutomaticProjectNavigationTargetTab =>
  (projectTodoByHumanCounts[targetPjcode] ?? 0) > 0 ? 'todo-by-human' : 'prs';

export type ConsoleTimerLandedTabItemCount = {
  tabName: string;
  itemCount: number;
};

export type ConsoleTimerLandedTabAdvanceDecideInput = {
  landedTabName: string;
  landedTabSnapshotIsFresh: boolean;
  navigableTabItemCountsInBoardOrder: ConsoleTimerLandedTabItemCount[];
};

export const consoleTimerLandedTabAdvanceDecide = (
  input: ConsoleTimerLandedTabAdvanceDecideInput,
): string | null => {
  if (!input.landedTabSnapshotIsFresh) {
    return null;
  }
  if (!isConsoleOwnerActedOnTab(input.landedTabName)) {
    return null;
  }
  const landedTabHasItems = input.navigableTabItemCountsInBoardOrder.some(
    (tab) => tab.tabName === input.landedTabName && tab.itemCount > 0,
  );
  if (landedTabHasItems) {
    return null;
  }
  const firstNonEmptyTab = input.navigableTabItemCountsInBoardOrder.find(
    (tab) =>
      tab.tabName !== input.landedTabName &&
      isConsoleOwnerActedOnTab(tab.tabName) &&
      tab.itemCount > 0,
  );
  return firstNonEmptyTab === undefined ? null : firstNonEmptyTab.tabName;
};
