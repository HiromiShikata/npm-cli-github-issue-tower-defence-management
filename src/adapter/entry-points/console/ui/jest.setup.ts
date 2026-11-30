import { deserialize, serialize } from 'node:v8';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom';
import { setPersistedConsoleActionsForStory } from './src/features/console/hooks/consoleActionDelivery';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => deserialize(serialize(value)) as T,
    configurable: true,
  });
}

beforeEach(() => {
  setPersistedConsoleActionsForStory([]);
});
