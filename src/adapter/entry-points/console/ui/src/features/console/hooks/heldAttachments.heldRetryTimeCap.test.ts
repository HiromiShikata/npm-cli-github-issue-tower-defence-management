import {
  FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
} from '../logic/failedSubmitAutoRetry';
import { heldRetryTimeFor } from './heldAttachments';

const NOW_EPOCH_MS = 1_798_000_000_000;

describe('heldRetryTimeFor', () => {
  it.each([
    {
      name: 'caps a reported hour-long retry time to the automatic retry maximum',
      reported: NOW_EPOCH_MS + 3_600_000,
      expected: NOW_EPOCH_MS + FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
    },
    {
      name: 'keeps a reported retry time within the maximum',
      reported: NOW_EPOCH_MS + 60_000,
      expected: NOW_EPOCH_MS + 60_000,
    },
    {
      name: 'uses the first automatic retry delay when nothing was reported',
      reported: undefined,
      expected: NOW_EPOCH_MS + 30_000,
    },
  ])('$name', ({ reported, expected }) => {
    expect(heldRetryTimeFor(reported, NOW_EPOCH_MS)).toBe(expected);
  });
});
