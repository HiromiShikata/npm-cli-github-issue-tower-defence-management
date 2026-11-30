import { deserialize, serialize } from 'node:v8';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom';
import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './src/features/console/hooks/consoleActionDelivery';
import { durableSubmitQueueStore } from './src/features/console/lib/durableSubmitQueueStore';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => deserialize(serialize(value)) as T,
    configurable: true,
  });
}

beforeEach(async () => {
  await whenPersistedWritesSettled();
  const stored = await durableSubmitQueueStore.listActions();
  await Promise.all(
    stored.map((action) => durableSubmitQueueStore.removeAction(action.id)),
  );
  setPersistedConsoleActionsForStory([]);
});
