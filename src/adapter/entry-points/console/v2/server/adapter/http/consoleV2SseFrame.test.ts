import type { ConsoleV2ChangeEntryDto } from './consoleV2HttpDto';
import {
  consoleV2SsePatchFrame,
  consoleV2SseResyncFrame,
} from './consoleV2SseFrame';

describe('consoleV2SsePatchFrame', () => {
  it('serializes a patch entry with an id and blank line terminator', () => {
    const entry: ConsoleV2ChangeEntryDto = {
      revision: 4,
      change: { kind: 'delete', projectItemId: 'item-2' },
    };
    expect(consoleV2SsePatchFrame(entry)).toBe(
      'id: 4\nevent: patch\ndata: {"revision":4,"change":{"kind":"delete","projectItemId":"item-2"}}\n\n',
    );
  });
});

describe('consoleV2SseResyncFrame', () => {
  it('serializes a resync event without an id line', () => {
    expect(consoleV2SseResyncFrame(8, 'cursorOlderThanRetainedRange')).toBe(
      'event: resync\ndata: {"latestRevision":8,"reason":"cursorOlderThanRetainedRange"}\n\n',
    );
  });
});
