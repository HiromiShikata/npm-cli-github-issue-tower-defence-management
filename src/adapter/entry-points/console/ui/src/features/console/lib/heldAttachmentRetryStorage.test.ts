import {
  clearHeldAttachmentRetryTime,
  loadHeldAttachmentRetryTime,
  saveHeldAttachmentRetryTime,
} from './heldAttachmentRetryStorage';

// Within the 300 s held-upload cap, so a read returns the stored value unchanged.
const NEAR_FUTURE_EPOCH_MS = Date.now() + 60_000;

describe('held attachment retry time storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it.each([
    {
      name: 'round trips a saved retry time',
      arrange: () =>
        saveHeldAttachmentRetryTime('held-a', NEAR_FUTURE_EPOCH_MS),
      read: () => loadHeldAttachmentRetryTime('held-a'),
      expected: NEAR_FUTURE_EPOCH_MS,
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

describe('held attachment retry time storage cap on read', () => {
  const NOW_EPOCH_MS = 1_798_000_000_000;

  beforeEach(() => {
    window.localStorage.clear();
    jest.spyOn(Date, 'now').mockReturnValue(NOW_EPOCH_MS);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('releases a stored hour-long hold to the automatic retry maximum from now', () => {
    saveHeldAttachmentRetryTime('held-a', NOW_EPOCH_MS + 3_600_000);

    expect(loadHeldAttachmentRetryTime('held-a')).toBe(NOW_EPOCH_MS + 300_000);
  });
});
