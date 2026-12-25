import type {
  ServerGateway,
  ServerOperationSubmitInput,
} from '../../usecase/adapter-interface/serverGateway';
import {
  httpServerProjectItemDtoSchema,
  httpServerSnapshotBodySchema,
  mapHttpServerProjectDto,
  mapHttpServerProjectItemDto,
  mapHttpServerStoryDto,
} from './httpServerGatewayDto';

export class ServerGatewayContractError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ServerGatewayContractError';
  }
}

type HttpServerGatewayDependencies = { baseUrl: string; fetch: typeof fetch };

const contractError = (
  message: string,
  cause?: unknown,
): ServerGatewayContractError => {
  const suffix = cause instanceof Error ? `: ${cause.message}` : '';
  return new ServerGatewayContractError(`${message}${suffix}`);
};

const readJson = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch (error) {
    throw contractError('Invalid JSON response', error);
  }
};

const readJsonContract = async (response: Response): Promise<unknown> => {
  try {
    return await readJson(response);
  } catch (error) {
    if (error instanceof ServerGatewayContractError) throw error;
    throw contractError('Invalid JSON response', error);
  }
};

const parseBody = <T>(parse: () => T): T => {
  try {
    return parse();
  } catch (error) {
    if (error instanceof ServerGatewayContractError) throw error;
    throw contractError('Invalid server response', error);
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const urlFor = (baseUrl: string, pjcode: string, resource: string): string =>
  `${baseUrl.replace(/\/$/, '')}/v2/api/projects/${encodeURIComponent(pjcode)}/${resource}`;

export const createHttpServerGateway = ({
  baseUrl,
  fetch: fetchRequest,
}: HttpServerGatewayDependencies): ServerGateway => ({
  readChangesAfter: async (pjcode, cursorRevision) => {
    let response: Response;
    try {
      response = await fetchRequest(
        `${urlFor(baseUrl, pjcode, 'changes')}?cursor=${cursorRevision}`,
        { credentials: 'same-origin' },
      );
    } catch (error) {
      throw contractError('Server request failed', error);
    }
    if (response.status === 404) {
      const body = await readJsonContract(response);
      if (
        typeof body === 'object' &&
        body !== null &&
        'error' in body &&
        body.error === 'unknownProject'
      )
        return { kind: 'unknownProject' };
    }
    if (response.status === 400) {
      const body = await readJsonContract(response);
      if (
        typeof body === 'object' &&
        body !== null &&
        'error' in body &&
        body.error === 'invalidCursor'
      )
        return { kind: 'invalidCursorRevision' };
    }
    if (response.status !== 200)
      throw new ServerGatewayContractError(
        `Unexpected server response status ${response.status}`,
      );
    const value = await readJsonContract(response);
    if (!isRecord(value) || typeof value.kind !== 'string')
      throw new ServerGatewayContractError('Invalid server response kind');
    const kind = value.kind;
    if (kind === 'upToDate' && typeof value.latestRevision === 'number')
      return { kind, latestRevision: value.latestRevision };
    if (
      kind === 'fullResyncRequired' &&
      typeof value.latestRevision === 'number' &&
      (value.reason === 'cursorOlderThanRetainedRange' ||
        value.reason === 'cursorAheadOfLatestRevision')
    )
      return {
        kind,
        latestRevision: value.latestRevision,
        reason: value.reason,
      };
    if (
      kind === 'changes' &&
      typeof value.latestRevision === 'number' &&
      Array.isArray(value.entries)
    ) {
      return {
        kind,
        latestRevision: value.latestRevision,
        entries: value.entries.map((entry: unknown) => {
          if (
            !isRecord(entry) ||
            typeof entry.revision !== 'number' ||
            !isRecord(entry.change)
          )
            throw new ServerGatewayContractError('Invalid change entry');
          const change = entry.change;
          if (typeof change.kind !== 'string')
            throw new ServerGatewayContractError('Invalid change entry');
          if (
            change.kind === 'delete' &&
            typeof change.projectItemId === 'string'
          )
            return {
              revision: entry.revision,
              change: {
                kind: 'delete' as const,
                projectItemId: change.projectItemId,
              },
            };
          if (change.kind === 'upsert') {
            const item = parseBody(() =>
              httpServerProjectItemDtoSchema.parse(change.projectItem),
            );
            return {
              revision: entry.revision,
              change: {
                kind: 'upsert' as const,
                projectItem: mapHttpServerProjectItemDto(item),
              },
            };
          }
          throw new ServerGatewayContractError('Invalid change kind');
        }),
      };
    }
    throw new ServerGatewayContractError('Invalid response kind or fields');
  },
  readFullSnapshot: async (pjcode) => {
    let response: Response;
    try {
      response = await fetchRequest(urlFor(baseUrl, pjcode, 'snapshot'), {
        credentials: 'same-origin',
      });
    } catch (error) {
      throw contractError('Server request failed', error);
    }
    if (response.status === 404) {
      const body = await readJsonContract(response);
      if (
        typeof body === 'object' &&
        body !== null &&
        'error' in body &&
        body.error === 'unknownProject'
      )
        return { kind: 'unknownProject' };
    }
    if (response.status !== 200)
      throw new ServerGatewayContractError(
        `Unexpected server response status ${response.status}`,
      );
    const body = await readJsonContract(response);
    const snapshot = parseBody(() => httpServerSnapshotBodySchema.parse(body));
    return {
      kind: 'snapshot',
      latestRevision: snapshot.revision,
      project: mapHttpServerProjectDto(snapshot.project),
      stories: snapshot.stories.map(mapHttpServerStoryDto),
      projectItems: snapshot.projectItems.map(mapHttpServerProjectItemDto),
    };
  },
  submitOperation: async (pjcode, operation: ServerOperationSubmitInput) => {
    let response: Response;
    try {
      response = await fetchRequest(urlFor(baseUrl, pjcode, 'operations'), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': operation.operationId,
        },
        credentials: 'same-origin',
        body: JSON.stringify(operation),
      });
    } catch {
      return { kind: 'notReached' };
    }
    if (response.status === 200) {
      const body = await readJsonContract(response);
      if (
        typeof body === 'object' &&
        body !== null &&
        'kind' in body &&
        body.kind === 'applied'
      )
        return { kind: 'applied' };
      throw new ServerGatewayContractError('Invalid operation response');
    }
    if (response.status === 422) {
      const body = await readJson(response);
      if (
        typeof body === 'object' &&
        body !== null &&
        'kind' in body &&
        body.kind === 'rejected' &&
        'reason' in body &&
        typeof body.reason === 'string'
      )
        return { kind: 'rejected', reason: body.reason };
      throw new ServerGatewayContractError('Invalid operation response');
    }
    throw new ServerGatewayContractError(
      `Unexpected operation response status ${response.status}`,
    );
  },
});
