import { describe, expect, it } from 'vitest';
import { parseSyncWorkerStartMessage } from './syncWorkerStartMessage';

describe('parseSyncWorkerStartMessage', () => {
  it.each([
    [
      { kind: 'start', pjcode: 'demo', baseUrl: 'https://console.test' },
      { kind: 'start', pjcode: 'demo', baseUrl: 'https://console.test' },
    ],
    [{ kind: 'start', pjcode: '', baseUrl: 'https://console.test' }, null],
    [{ kind: 'start', pjcode: 'demo' }, null],
    [{ kind: 'stop', pjcode: 'demo', baseUrl: 'https://console.test' }, null],
    [null, null],
    ['start', null],
  ])('parses %j', (value, expected) => {
    expect(parseSyncWorkerStartMessage(value)).toEqual(expected);
  });
});
