import type { ServerChangeStream } from '../../usecase/adapter-interface/serverChangeStream';

type EventSourceLike = {
  addEventListener: (
    type: string,
    listener: (event?: { data?: string; lastEventId?: string }) => void,
  ) => void;
  close: () => void;
  onerror: ((event: Event) => void) | null;
};

type SseServerChangeStreamDependencies = {
  baseUrl: string;
  readCursorRevision: (pjcode: string) => number;
  createEventSource?: (url: string) => EventSourceLike;
};

export const createSseServerChangeStream = ({
  baseUrl,
  readCursorRevision,
  createEventSource = (url) => new EventSource(url),
}: SseServerChangeStreamDependencies): ServerChangeStream => ({
  subscribe: (pjcode, handlers) => {
    let active = true;
    let invalidResync = false;
    let lastPatchRevision = readCursorRevision(pjcode);
    let source: EventSourceLike | null = null;
    const open = (cursorRevision: number): void => {
      if (!active || invalidResync) return;
      source?.close();
      source = createEventSource(
        `${baseUrl.replace(/\/$/, '')}/v2/api/projects/${encodeURIComponent(pjcode)}/stream?cursor=${cursorRevision}`,
      );
      source.addEventListener('patch', (event) => {
        if (!active || invalidResync) return;
        const revision = Number(event?.lastEventId);
        if (Number.isInteger(revision)) lastPatchRevision = revision;
        handlers.onPatch();
      });
      source.addEventListener('resync', (event) => {
        if (!active || invalidResync) return;
        let latestRevision: unknown;
        try {
          latestRevision = JSON.parse(event?.data ?? '').latestRevision;
        } catch {
          latestRevision = undefined;
        }
        source?.close();
        handlers.onResync();
        if (
          typeof latestRevision !== 'number' ||
          !Number.isInteger(latestRevision)
        ) {
          invalidResync = true;
          console.error('Invalid SSE resync latestRevision', event?.data);
          return;
        }
        lastPatchRevision = latestRevision;
        open(latestRevision);
      });
      source.onerror = () => {
        if (active && !invalidResync) open(lastPatchRevision);
      };
    };
    open(lastPatchRevision);
    return () => {
      active = false;
      source?.close();
    };
  },
});
