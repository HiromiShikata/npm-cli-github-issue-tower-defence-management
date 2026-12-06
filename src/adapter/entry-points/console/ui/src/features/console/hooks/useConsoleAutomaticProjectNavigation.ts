import { useEffect, useRef } from 'react';
import {
  consoleAutomaticProjectNavigationDecide,
  consoleAutomaticProjectNavigationTargetTabDecide,
  DEFAULT_TIMER_MINUTES,
} from '../../../../../../../../domain/usecases/ConsoleAutomaticProjectNavigationDecideUseCase';
import { navigatePush } from '../lib/navigation';

export const useConsoleAutomaticProjectNavigation = (
  timerMode: boolean,
  isTimerExpired: (minutes: number) => boolean,
  prsCount: number,
  todoByHumanCount: number,
  pjcode: string | null,
  pjcodes: string[],
  projectMinutes: Record<string, number>,
  prsSnapshotLoaded: boolean,
  todoByHumanSnapshotLoaded: boolean,
  prsSnapshotFromCache: boolean,
  todoByHumanSnapshotFromCache: boolean,
  explicitlySelectedPjcode: string | null,
  enqueueSequence: number,
  openTaskItemKey: string | null,
  dialogOpen: boolean,
  projectTodoByHumanCounts: Record<string, number>,
  projectAwaitingOwnerCounts: Record<string, number>,
  projectErrors: Record<string, string> = {},
): void => {
  const skipCountRef = useRef(0);
  const evaluatedPjcodeRef = useRef<string | null>(null);
  const lastHandledEnqueueSequenceRef = useRef(0);
  const lastEvaluatedPjcodesWithMinutesRef = useRef<{
    pjcode: string;
    pjcodesWithMinutes: string[];
  } | null>(null);

  useEffect(() => {
    if (!timerMode || pjcode === null) {
      skipCountRef.current = 0;
      evaluatedPjcodeRef.current = null;
      lastEvaluatedPjcodesWithMinutesRef.current = null;
      return;
    }

    const actionNewlyEnqueued =
      enqueueSequence !== lastHandledEnqueueSequenceRef.current;
    if (actionNewlyEnqueued) {
      lastHandledEnqueueSequenceRef.current = enqueueSequence;
    }

    const currentPjcodesWithMinutes = pjcodes.filter(
      (code) => (projectMinutes[code] ?? DEFAULT_TIMER_MINUTES) > 0,
    );
    const lastEvaluatedPjcodesWithMinutes =
      lastEvaluatedPjcodesWithMinutesRef.current;
    const aProjectGainedRemainingMinutesSinceTheCurrentProjectWasLastEvaluated =
      lastEvaluatedPjcodesWithMinutes !== null &&
      lastEvaluatedPjcodesWithMinutes.pjcode === pjcode &&
      currentPjcodesWithMinutes.some(
        (code) =>
          !lastEvaluatedPjcodesWithMinutes.pjcodesWithMinutes.includes(code),
      );
    lastEvaluatedPjcodesWithMinutesRef.current = {
      pjcode,
      pjcodesWithMinutes: currentPjcodesWithMinutes,
    };

    const decision = consoleAutomaticProjectNavigationDecide({
      actionNewlyEnqueued,
      timerElapsed: isTimerExpired(
        projectMinutes[pjcode] ?? DEFAULT_TIMER_MINUTES,
      ),
      remainingCountIsZero: prsCount === 0 && todoByHumanCount === 0,
      snapshotsReady:
        prsSnapshotLoaded &&
        todoByHumanSnapshotLoaded &&
        !prsSnapshotFromCache &&
        !todoByHumanSnapshotFromCache,
      explicitlySelectedPjcodeMatchesCurrent:
        explicitlySelectedPjcode !== null &&
        pjcode === explicitlySelectedPjcode,
      taskOpen: openTaskItemKey !== null,
      dialogOpen,
      aProjectGainedRemainingMinutesSinceTheCurrentProjectWasLastEvaluated,
      pjcode,
      pjcodes,
      projectMinutes,
      skipCount: skipCountRef.current,
      evaluatedPjcode: evaluatedPjcodeRef.current,
      projectTodoByHumanCounts,
      projectAwaitingOwnerCounts,
      projectErrors,
    });

    skipCountRef.current = decision.nextSkipCount;
    evaluatedPjcodeRef.current = decision.nextEvaluatedPjcode;
    if (decision.targetPjcode !== null) {
      const targetTab = consoleAutomaticProjectNavigationTargetTabDecide(
        decision.targetPjcode,
        projectTodoByHumanCounts,
      );
      navigatePush(`/projects/${decision.targetPjcode}/${targetTab}`);
    }
  }, [
    timerMode,
    isTimerExpired,
    prsCount,
    todoByHumanCount,
    pjcode,
    pjcodes,
    projectMinutes,
    prsSnapshotLoaded,
    todoByHumanSnapshotLoaded,
    prsSnapshotFromCache,
    todoByHumanSnapshotFromCache,
    explicitlySelectedPjcode,
    enqueueSequence,
    openTaskItemKey,
    dialogOpen,
    projectTodoByHumanCounts,
    projectAwaitingOwnerCounts,
    projectErrors,
  ]);
};
