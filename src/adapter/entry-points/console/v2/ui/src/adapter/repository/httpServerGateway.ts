import type {
  ServerGateway,
  ServerOperationSubmitInput,
} from '../../usecase/adapter-interface/serverGateway';
import {
  ServerGatewayContractError,
  ServerOperationUnsupportedKindError,
} from '../../usecase/adapter-interface/serverGateway';
import {
  httpServerChangeDtoSchema,
  httpServerSnapshotBodySchema,
  mapHttpServerProjectDto,
  mapHttpServerProjectItemDto,
  mapHttpServerStoryDto,
} from './httpServerGatewayDto';

export { ServerGatewayContractError };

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
          if (!isRecord(entry) || typeof entry.revision !== 'number')
            throw new ServerGatewayContractError('Invalid change entry');
          const change = parseBody(() =>
            httpServerChangeDtoSchema.parse(entry.change),
          );
          if (change.kind === 'upsert')
            return {
              revision: entry.revision,
              change: {
                kind: 'upsert',
                projectItem: mapHttpServerProjectItemDto(change.projectItem),
              },
            };
          if (change.kind === 'upsertStory')
            return { revision: entry.revision, change };
          if (change.kind === 'upsertProject')
            return {
              revision: entry.revision,
              change: {
                kind: 'upsertProject',
                project: mapHttpServerProjectDto(change.project),
              },
            };
          return { revision: entry.revision, change };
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
    const snapshot = parseBody(() =>
      httpServerSnapshotBodySchema.parse(
        isRecord(body) && !('defaultNameWithOwner' in body)
          ? { ...body, defaultNameWithOwner: null }
          : body,
      ),
    );
    return {
      kind: 'snapshot',
      latestRevision: snapshot.latestRevision,
      project: mapHttpServerProjectDto(snapshot.project),
      stories: snapshot.stories.map(mapHttpServerStoryDto),
      projectItems: snapshot.projectItems.map(mapHttpServerProjectItemDto),
      ...(isRecord(body) && 'defaultNameWithOwner' in body
        ? { defaultNameWithOwner: snapshot.defaultNameWithOwner ?? null }
        : {}),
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
        body: JSON.stringify({
          ...operation,
          kind: operation.value.kind,
        }),
      });
    } catch {
      return { kind: 'notReached' };
    }
    if (response.status === 503) return { kind: 'notReached' };
    if ([400, 404, 409].includes(response.status)) {
      const body = await readJsonContract(response);
      if (isRecord(body)) {
        if (typeof body.error === 'string')
          return { kind: 'rejected', reason: body.error };
        if (typeof body.kind === 'string')
          return { kind: 'rejected', reason: body.kind };
      }
      throw new ServerGatewayContractError(
        'Invalid operation rejection response',
      );
    }
    if (response.status === 501) {
      const body = await readJsonContract(response);
      if (isRecord(body) && body.kind === 'unsupportedKind')
        throw new ServerOperationUnsupportedKindError();
      throw new ServerGatewayContractError(
        'Invalid unsupported operation response',
      );
    }
    if (response.status === 200) {
      const body = await readJsonContract(response);
      if (
        typeof body === 'object' &&
        body !== null &&
        'kind' in body &&
        body.kind === 'applied'
      )
        return {
          kind: 'applied',
          ...('createdIssueUrl' in body &&
          typeof body.createdIssueUrl === 'string'
            ? { createdIssueUrl: body.createdIssueUrl }
            : {}),
        };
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
