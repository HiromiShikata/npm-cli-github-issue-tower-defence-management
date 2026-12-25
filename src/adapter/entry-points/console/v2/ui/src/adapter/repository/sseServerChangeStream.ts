import type { ServerChangeStream } from '../../usecase/adapter-interface/serverChangeStream';

type EventSourceLike = {
  addEventListener: (
    type: string,
    listener: (event?: { data?: string; lastEventId?: string }) => void,
  ) => void;
  close: () => void;
  readyState: number;
  onerror: ((event: Event) => void) | null;
};
type LegacyEventSourceLike = Omit<EventSourceLike, 'readyState'>;

type SseServerChangeStreamDependencies = {
  baseUrl: string;
  readCursorRevision: (pjcode: string) => number;
  createEventSource?: (url: string) => EventSourceLike | LegacyEventSourceLike;
  scheduleReconnect?: (
    delayMilliseconds: number,
    callback: () => void,
  ) => () => void;
};

export const createSseServerChangeStream = ({
  baseUrl,
  readCursorRevision,
  createEventSource = (url) => new EventSource(url),
  scheduleReconnect = (delayMilliseconds, callback) => {
    const timerId = globalThis.setTimeout(callback, delayMilliseconds);
    return () => globalThis.clearTimeout(timerId);
  },
}: SseServerChangeStreamDependencies): ServerChangeStream => ({
  subscribe: (pjcode, handlers) => {
    let active = true;
    let invalidResync = false;
    let lastPatchRevision = readCursorRevision(pjcode);
    let source: EventSourceLike | null = null;
    let cancelScheduledReconnect: (() => void) | null = null;
    const open = (cursorRevision: number): void => {
      if (!active || invalidResync) return;
      cancelScheduledReconnect?.();
      cancelScheduledReconnect = null;
      source?.close();
      const createdSource = createEventSource(
        `${baseUrl.replace(/\/$/, '')}/v2/api/projects/${encodeURIComponent(pjcode)}/stream?cursor=${cursorRevision}`,
      );
      source =
        'readyState' in createdSource
          ? createdSource
          : { ...createdSource, readyState: 1 };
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
        if (!active || invalidResync || source?.readyState !== 2) return;
        if (cancelScheduledReconnect !== null) return;
        cancelScheduledReconnect = scheduleReconnect(5000, () => {
          cancelScheduledReconnect = null;
          open(lastPatchRevision);
        });
      };
    };
    open(lastPatchRevision);
    return () => {
      active = false;
      cancelScheduledReconnect?.();
      cancelScheduledReconnect = null;
      source?.close();
    };
  },
});
