import {
  type ConsoleStoryMove,
  postConsoleReorderStory,
  postConsoleReorderStoryMoves,
  type WrittenStory,
} from '../lib/consoleApi';

type StoryWriteChain = { current: Promise<unknown> };

type StoryMoveOutcome = {
  resolve: (stories: WrittenStory[] | null) => void;
  reject: (error: unknown) => void;
};

type StoryMoveBatch = {
  pjcode: string;
  moves: ConsoleStoryMove[];
  outcomes: StoryMoveOutcome[];
  started: boolean;
};

const storyMoveOutcome = (): {
  promise: Promise<WrittenStory[] | null>;
  outcome: StoryMoveOutcome;
} => {
  let resolvePromise!: (stories: WrittenStory[] | null) => void;
  let rejectPromise!: (error: unknown) => void;
  return {
    promise: new Promise<WrittenStory[] | null>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    }),
    outcome: { resolve: resolvePromise, reject: rejectPromise },
  };
};

export const createConsoleStoryMoveBatch = (chain: StoryWriteChain) => {
  let openBatch: StoryMoveBatch | null = null;

  const prepare = (
    pjcode: string,
    move: ConsoleStoryMove,
  ): {
    start: () => Promise<WrittenStory[] | null>;
    promise: Promise<WrittenStory[] | null>;
  } => {
    const { promise, outcome } = storyMoveOutcome();
    if (openBatch !== null) {
      openBatch.moves.push(move);
      openBatch.outcomes.push(outcome);
      return { start: () => promise, promise };
    }
    const batch: StoryMoveBatch = {
      pjcode,
      moves: [move],
      outcomes: [outcome],
      started: false,
    };
    openBatch = batch;
    const start = (): Promise<WrittenStory[] | null> => {
      if (batch.started) return promise;
      batch.started = true;
      if (openBatch === batch) openBatch = null;
      const run = chain.current
        .catch(() => undefined)
        .then(async () => {
          try {
            if (batch.moves.length === 1) {
              const move = batch.moves[0];
              const stories = await postConsoleReorderStory({
                pjcode: batch.pjcode,
                storyOptionId: move.storyOptionId,
                direction: move.direction,
                targetStoryOptionId: move.targetStoryOptionId,
                actionId: move.actionId,
              });
              batch.outcomes[0].resolve(stories);
              return;
            }
            const result = await postConsoleReorderStoryMoves({
              pjcode: batch.pjcode,
              moves: batch.moves,
            });
            for (const [index, moveResult] of result.moveResults.entries()) {
              if (moveResult.ok) {
                batch.outcomes[index]?.resolve(result.stories);
              } else {
                batch.outcomes[index]?.reject(new Error(moveResult.error));
              }
            }
            for (
              let index = result.moveResults.length;
              index < batch.outcomes.length;
              index += 1
            ) {
              batch.outcomes[index].resolve(result.stories);
            }
          } catch (error) {
            for (const batchOutcome of batch.outcomes)
              batchOutcome.reject(error);
          }
        });
      chain.current = run.catch(() => undefined);
      return promise;
    };
    return { start, promise };
  };

  return {
    prepare,
    close: (): void => {
      openBatch = null;
    },
  };
};
