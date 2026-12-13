import {
  clearHeldAttachmentRetryTime,
  loadHeldAttachmentRetryTime,
  saveHeldAttachmentRetryTime,
} from './heldAttachmentRetryStorage';

describe('held attachment retry time storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it.each([
    {
      name: 'round trips a saved retry time',
      arrange: () => saveHeldAttachmentRetryTime('held-a', 1_800_000_000_000),
      read: () => loadHeldAttachmentRetryTime('held-a'),
      expected: 1_800_000_000_000,
    },
    {
      name: 'returns null for an unknown id',
      arrange: () => undefined,
      read: () => loadHeldAttachmentRetryTime('unknown'),
      expected: null,
    },
    {
      name: 'removes a cleared retry time',
      arrange: () => {
        saveHeldAttachmentRetryTime('held-a', 1_800_000_000_000);
        clearHeldAttachmentRetryTime('held-a');
      },
      read: () => loadHeldAttachmentRetryTime('held-a'),
      expected: null,
    },
    {
      name: 'treats a corrupt stored value as empty',
      arrange: () =>
        window.localStorage.setItem(
          'console-held-attachment-retry-times',
          '{not-json',
        ),
      read: () => loadHeldAttachmentRetryTime('held-a'),
      expected: null,
    },
  ])('$name', ({ arrange, read, expected }) => {
    arrange();
    expect(read()).toBe(expected);
  });
});
