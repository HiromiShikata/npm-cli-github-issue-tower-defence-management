import { yieldToMainThread } from './yieldToMainThread';

export type ConsoleDetailPage = {
  revision: number;
  mode: 'full' | 'delta' | 'reset';
  details: Array<{
    projectItemId: string;
    revision: number;
    detail: object;
  }>;
  removedDetails: string[];
  nextOffset: number | null;
};

export type ConsoleDetailsSyncInput = {
  pjcode: string;
  readRevision: (pjcode: string) => Promise<number | null>;
  writeRevision: (pjcode: string, revision: number) => Promise<void>;
  replaceAll: (pjcode: string) => Promise<void>;
  writeDetails: (
    pjcode: string,
    details: ConsoleDetailPage['details'],
  ) => Promise<void>;
  deleteDetails: (pjcode: string, projectItemIds: string[]) => Promise<void>;
  fetchPage: (
    request: {
      pjcode: string;
      sinceRevision: number | null;
      offset: number;
    },
    signal: AbortSignal,
  ) => Promise<unknown>;
  signal: AbortSignal;
};

const MAX_RESTARTS = 3;

/**
 * Project item ids whose detail this sync wrote to the device and that the
 * item detail prefetch has not yet taken. The prefetch skips the network for
 * them, so the sync and the prefetch do not fetch the same item twice.
 */
const deliveredProjectItemIds = new Set<string>();

/** Takes the delivered mark of one project item; true only the first time. */
export const takeConsoleDetailDelivered = (projectItemId: string): boolean =>
  deliveredProjectItemIds.delete(projectItemId);

const isConsoleDetailPage = (value: unknown): value is ConsoleDetailPage =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { revision?: unknown }).revision === 'number' &&
  Array.isArray((value as { details?: unknown }).details);

/**
 * Pages through the details that changed after the stored revision. The stored
 * revision moves forward only after a pass completes without the server revision
 * changing underneath it.
 */
export const syncConsoleProjectDetails = async (
  input: ConsoleDetailsSyncInput,
): Promise<{ revision: number }> => {
  const storedRevision = await input.readRevision(input.pjcode);
  let sinceRevision = storedRevision;
  for (let restart = 0; restart <= MAX_RESTARTS; restart += 1) {
    if (sinceRevision === null) await input.replaceAll(input.pjcode);
    let pageRevision: number | null = null;
    let offset = 0;
    let restartRequired = false;
    for (;;) {
      const body = await input.fetchPage(
        { pjcode: input.pjcode, sinceRevision, offset },
        input.signal,
      );
      if (!isConsoleDetailPage(body)) {
        throw new Error('Invalid console detail response');
      }
      if (body.mode === 'reset') {
        restartRequired = true;
        sinceRevision = null;
        break;
      }
      if (pageRevision !== null && body.revision !== pageRevision) {
        restartRequired = true;
        break;
      }
      pageRevision = body.revision;
      if (offset === 0 && body.removedDetails.length > 0) {
        await input.deleteDetails(input.pjcode, body.removedDetails);
      }
      if (body.details.length > 0) {
        for (let index = 0; index < body.details.length; index += 25) {
          const chunk = body.details.slice(index, index + 25);
          await input.writeDetails(input.pjcode, chunk);
          for (const delivered of chunk) {
            deliveredProjectItemIds.add(delivered.projectItemId);
          }
          if (index + 25 < body.details.length) await yieldToMainThread();
        }
      }
      if (body.nextOffset === null) break;
      offset = body.nextOffset;
    }
    if (!restartRequired && pageRevision !== null) {
      await input.writeRevision(input.pjcode, pageRevision);
      return { revision: pageRevision };
    }
  }
  throw new Error('Console detail sync did not settle');
};
