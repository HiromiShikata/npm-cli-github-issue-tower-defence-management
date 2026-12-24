import type {
  ServerChangeStream,
  ServerChangeStreamHandlers,
} from './adapter-interface/serverChangeStream';

type Subscriber = { handlers: ServerChangeStreamHandlers };

export const createInMemoryServerChangeStream = (): ServerChangeStream & {
  emitPatch: (pjcode: string) => void;
  emitResync: (pjcode: string) => void;
  subscriberCount: (pjcode: string) => number;
} => {
  const subscribers = new Map<string, Set<Subscriber>>();
  const subscribe = (pjcode: string, handlers: ServerChangeStreamHandlers) => {
    const projectSubscribers = subscribers.get(pjcode) ?? new Set<Subscriber>();
    const subscriber = { handlers };
    projectSubscribers.add(subscriber);
    subscribers.set(pjcode, projectSubscribers);
    return () => {
      projectSubscribers.delete(subscriber);
    };
  };
  const emit = (pjcode: string, event: 'onPatch' | 'onResync') => {
    for (const subscriber of [...(subscribers.get(pjcode) ?? [])])
      subscriber.handlers[event]();
  };
  return {
    subscribe,
    emitPatch: (pjcode) => emit(pjcode, 'onPatch'),
    emitResync: (pjcode) => emit(pjcode, 'onResync'),
    subscriberCount: (pjcode) => subscribers.get(pjcode)?.size ?? 0,
  };
};
