import type { ServerChangeStream } from '../../usecase/adapter-interface/serverChangeStream';

type EventSourceLike = {
  addEventListener: (
    type: string,
    listener: (event?: { lastEventId?: string }) => void,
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
    let resynced = false;
    let lastPatchRevision = readCursorRevision(pjcode);
    let source: EventSourceLike | null = null;
    const open = (cursorRevision: number): void => {
      if (!active || resynced) return;
      source?.close();
      source = createEventSource(
        `${baseUrl.replace(/\/$/, '')}/v2/api/projects/${encodeURIComponent(pjcode)}/stream?cursor=${cursorRevision}`,
      );
      source.addEventListener('patch', (event) => {
        if (!active || resynced) return;
        const revision = Number(event?.lastEventId);
        if (Number.isInteger(revision)) lastPatchRevision = revision;
        handlers.onPatch();
      });
      source.addEventListener('resync', () => {
        if (!active || resynced) return;
        resynced = true;
        source?.close();
        handlers.onResync();
      });
      source.onerror = () => {
        if (active && !resynced) open(lastPatchRevision);
      };
    };
    open(lastPatchRevision);
    return () => {
      active = false;
      source?.close();
    };
  },
});
