export type ConsoleOutboxAction = {
  actionId: string;
  createdAt: number;
  idempotencyKey: string;
  payload: unknown;
  error?: string;
};
const memory: ConsoleOutboxAction[] = [];
export const createConsoleOutbox = (
  input: { replay?: (action: ConsoleOutboxAction) => Promise<void> } = {},
) => ({
  enqueue: async (action: ConsoleOutboxAction) => {
    const index = memory.findIndex((item) => item.actionId === action.actionId);
    if (index < 0) memory.push({ ...action });
    return action;
  },
  list: async () => [...memory].sort((a, b) => a.createdAt - b.createdAt),
  close: async () => undefined,
  replayPending: async () => {
    let failed = 0;
    for (const action of [...memory].sort(
      (a, b) => a.createdAt - b.createdAt,
    )) {
      try {
        await input.replay?.(action);
        const index = memory.findIndex(
          (item) => item.actionId === action.actionId,
        );
        if (index >= 0) memory.splice(index, 1);
      } catch (error) {
        failed++;
        action.error = error instanceof Error ? error.message : String(error);
      }
    }
    return { failed };
  },
});
