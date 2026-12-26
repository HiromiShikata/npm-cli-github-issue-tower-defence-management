import type { ConsoleStoredLists } from './consoleListSync';
import {
  forgetStoredConsoleListsMemory,
  newestStoredConsoleLists,
  rememberStoredConsoleLists,
} from './consoleStoredListsMemory';

const lists = (pjcode: string, revision: number): ConsoleStoredLists => ({
  pjcode,
  revision,
  tabs: {},
});

describe('rememberStoredConsoleLists keeps the newest revision per project', () => {
  beforeEach(() => {
    forgetStoredConsoleListsMemory();
  });

  it.each([
    {
      name: 'an empty memory takes any revision',
      remembered: [],
      expectedRevision: null,
    },
    {
      name: 'a newer revision replaces an older one',
      remembered: [lists('acme', 10), lists('acme', 11)],
      expectedRevision: 11,
    },
    {
      name: 'an older revision never replaces a newer one',
      remembered: [lists('acme', 11), lists('acme', 10)],
      expectedRevision: 11,
    },
    {
      name: 'an equal revision replaces the held copy',
      remembered: [lists('acme', 10), lists('acme', 10)],
      expectedRevision: 10,
    },
  ])('$name', ({ remembered, expectedRevision }) => {
    for (const stored of remembered) rememberStoredConsoleLists(stored);
    expect(newestStoredConsoleLists('acme')?.revision ?? null).toBe(
      expectedRevision,
    );
  });

  it('holds each project separately', () => {
    rememberStoredConsoleLists(lists('acme', 4));
    rememberStoredConsoleLists(lists('other', 9));
    expect(newestStoredConsoleLists('acme')?.revision).toBe(4);
    expect(newestStoredConsoleLists('other')?.revision).toBe(9);
    expect(newestStoredConsoleLists('missing')).toBeNull();
  });
});
