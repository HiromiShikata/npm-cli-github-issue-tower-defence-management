export type ConsoleTimeTrackingSelection = {
  project: string;
  activity: 'work' | 'meeting';
  since: string;
};

export type ConsoleTimeTrackingSettings = {
  timerMode: boolean;
  projectMinutes: Record<string, number>;
};

export type ConsoleTimeTrackingSelectionApplyInput = {
  selection: ConsoleTimeTrackingSelection | null;
  previousSelection: ConsoleTimeTrackingSelection | null;
  configuredPjcodes: string[];
  unchangedPjcodes: string[];
  settings: ConsoleTimeTrackingSettings;
};

export type ConsoleTimeTrackingSelectionApplyResult =
  ConsoleTimeTrackingSettings & {
    lastAppliedSelection: ConsoleTimeTrackingSelection | null;
  };

const selectionsEqual = (
  first: ConsoleTimeTrackingSelection | null,
  second: ConsoleTimeTrackingSelection | null,
): boolean =>
  first === null
    ? second === null
    : second !== null &&
      first.project === second.project &&
      first.activity === second.activity &&
      first.since === second.since;

export const consoleTimeTrackingSelectionApply = ({
  selection,
  previousSelection,
  configuredPjcodes,
  unchangedPjcodes,
  settings,
}: ConsoleTimeTrackingSelectionApplyInput): ConsoleTimeTrackingSelectionApplyResult => {
  if (selection !== null && selectionsEqual(selection, previousSelection)) {
    return {
      ...settings,
      projectMinutes: { ...settings.projectMinutes },
      lastAppliedSelection: selection,
    };
  }

  const unchangedPjcodeSet = new Set(unchangedPjcodes);
  const configuredPjcodeSet = new Set(configuredPjcodes);
  const selectedProjectIsConfigured =
    selection !== null && configuredPjcodeSet.has(selection.project);
  const selectedProjectIsConfigurable =
    selectedProjectIsConfigured &&
    selection !== null &&
    !unchangedPjcodeSet.has(selection.project);
  const nextSettings: ConsoleTimeTrackingSettings = {
    timerMode: settings.timerMode,
    projectMinutes: { ...settings.projectMinutes },
  };

  if (selection?.activity === 'work' && selectedProjectIsConfigurable) {
    nextSettings.timerMode = true;
    for (const pjcode of configuredPjcodes) {
      if (unchangedPjcodeSet.has(pjcode)) {
        continue;
      }
      nextSettings.projectMinutes[pjcode] =
        pjcode === selection.project ? 1 : 0;
    }
  } else if (selection?.activity === 'meeting') {
    nextSettings.timerMode = false;
    if (selectedProjectIsConfigurable) {
      nextSettings.projectMinutes[selection.project] = 0;
    }
  } else if (selection === null) {
    nextSettings.timerMode = false;
    if (
      previousSelection !== null &&
      configuredPjcodeSet.has(previousSelection.project) &&
      !unchangedPjcodeSet.has(previousSelection.project)
    ) {
      nextSettings.projectMinutes[previousSelection.project] = 0;
    }
  }

  return { ...nextSettings, lastAppliedSelection: selection };
};
