import { describe, expect, it } from 'vitest';
import {
  rejectedOperationChangeResultOf,
  rejectedOperationListReadResultOf,
} from './rejectedOperationChangeResult';

describe('rejectedOperationChangeResultOf', () => {
  it.each([
    {
      name: 'a resent operation is changed',
      change: async () => ({ kind: 'resent' }),
      expected: { kind: 'changed' },
    },
    {
      name: 'a deleted operation is changed',
      change: async () => ({ kind: 'deleted' }),
      expected: { kind: 'changed' },
    },
    {
      name: 'a missing operation is a failure with its outcome as the reason',
      change: async () => ({ kind: 'notFound' }),
      expected: { kind: 'failed', reason: 'notFound' },
    },
    {
      name: 'a refused operation is a failure with its outcome as the reason',
      change: async () => ({ kind: 'refused' }),
      expected: { kind: 'failed', reason: 'refused' },
    },
    {
      name: 'an uncached project is a failure with its outcome as the reason',
      change: async () => ({ kind: 'projectNotCached' }),
      expected: { kind: 'failed', reason: 'projectNotCached' },
    },
    {
      name: 'a thrown error is a failure with its message as the reason',
      change: async (): Promise<{ kind: string }> => {
        throw new Error('invariant broke');
      },
      expected: { kind: 'failed', reason: 'invariant broke' },
    },
    {
      name: 'a thrown non-error value is a failure with its text as the reason',
      change: async (): Promise<{ kind: string }> => {
        throw 'disk full';
      },
      expected: { kind: 'failed', reason: 'disk full' },
    },
  ])('$name', async ({ change, expected }) => {
    expect(await rejectedOperationChangeResultOf(change)).toEqual(expected);
  });
});

describe('rejectedOperationListReadResultOf', () => {
  it.each([
    {
      name: 'a successful read is loaded with its entries',
      read: async () => ['entry'],
      expected: { kind: 'loaded', entries: ['entry'] },
    },
    {
      name: 'a thrown error is a failure with its message as the reason',
      read: async (): Promise<string[]> => {
        throw new Error('store unavailable');
      },
      expected: { kind: 'failed', reason: 'store unavailable' },
    },
  ])('$name', async ({ read, expected }) => {
    expect(await rejectedOperationListReadResultOf(read)).toEqual(expected);
  });
});
