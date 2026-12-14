/* eslint-disable @typescript-eslint/no-unsafe-call -- the export is added by the implementation task. */
import { ingestExitCodeOf } from './ingestInboundMessages';

describe('ingestExitCodeOf', () => {
  it.each([
    [{ failedCount: 0, rateLimitedCount: 0 }, 0],
    [{ failedCount: 0, rateLimitedCount: 2 }, 3],
    [{ failedCount: 1, rateLimitedCount: 2 }, 1],
    [{ failedCount: 1, rateLimitedCount: 0 }, 1],
  ])('maps %o to %i', (result, expected) => {
    expect(ingestExitCodeOf(result)).toBe(expected);
  });
});
