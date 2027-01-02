export type RejectedOperationChangeResult =
  { kind: 'changed' } | { kind: 'failed'; reason: string };

export type RejectedOperationListReadResult<Entry> =
  { kind: 'loaded'; entries: Entry[] } | { kind: 'failed'; reason: string };

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const rejectedOperationChangeResultOf = async (
  change: () => Promise<{ kind: string }>,
): Promise<RejectedOperationChangeResult> => {
  try {
    const outcome = await change();
    return outcome.kind === 'resent' || outcome.kind === 'deleted'
      ? { kind: 'changed' }
      : { kind: 'failed', reason: outcome.kind };
  } catch (error: unknown) {
    return { kind: 'failed', reason: reasonOf(error) };
  }
};

export const rejectedOperationListReadResultOf = async <Entry>(
  read: () => Promise<Entry[]>,
): Promise<RejectedOperationListReadResult<Entry>> => {
  try {
    return { kind: 'loaded', entries: await read() };
  } catch (error: unknown) {
    return { kind: 'failed', reason: reasonOf(error) };
  }
};
