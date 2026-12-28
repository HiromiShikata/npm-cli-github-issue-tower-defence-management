import { describe, expect, it } from 'vitest';
import {
  createTaskSaveResultFromSend,
  isCreateTaskButtonEnabled,
  validateCreateTaskTitle,
  validatePreparingLimitInput,
} from './consoleHeaderControls';

describe('createTaskSaveResultFromSend', () => {
  it.each([
    {
      name: 'server refused the create operation',
      sendResult: { rejectedOperationIds: ['op-1'] },
      expected: { ok: false },
    },
    {
      name: 'server applied or left the operation queued',
      sendResult: { rejectedOperationIds: ['op-2'] },
      expected: { ok: true },
    },
    {
      name: 'send did not run (no local store)',
      sendResult: null,
      expected: { ok: true },
    },
  ])('$name', ({ sendResult, expected }) => {
    const result = createTaskSaveResultFromSend('op-1', sendResult);
    expect(result).toMatchObject(expected);
    if (!expected.ok) {
      expect(result).toEqual({
        ok: false,
        reason: 'The server refused the task. No task was created.',
      });
    }
  });
});

describe('validatePreparingLimitInput', () => {
  it.each([
    { raw: '0', expected: { ok: true, value: 0 } },
    { raw: '5', expected: { ok: true, value: 5 } },
    { raw: '-1', expected: { ok: false } },
    { raw: '1.5', expected: { ok: false } },
  ])('returns the acceptance result for $raw', ({ raw, expected }) => {
    const result = validatePreparingLimitInput(raw);
    if (expected.ok) {
      expect(result).toEqual(expected);
    } else {
      expect(result).toMatchObject({ ok: false, reason: expect.any(String) });
    }
  });
});

describe('validateCreateTaskTitle', () => {
  it.each([
    { raw: '', expected: { ok: false } },
    { raw: '   ', expected: { ok: false } },
    { raw: '  New task  ', expected: { ok: true, title: 'New task' } },
  ])('returns the acceptance result for $raw', ({ raw, expected }) => {
    const result = validateCreateTaskTitle(raw);
    if (expected.ok) {
      expect(result).toEqual(expected);
    } else {
      expect(result).toMatchObject({ ok: false, reason: expect.any(String) });
    }
  });
});

describe('isCreateTaskButtonEnabled', () => {
  it.each([
    {
      input: { nameWithOwner: null, storyCount: 1 },
      expected: false,
    },
    {
      input: { nameWithOwner: 'example/acme', storyCount: 0 },
      expected: false,
    },
    {
      input: { nameWithOwner: 'example/acme', storyCount: 1 },
      expected: true,
    },
  ])('returns $expected for the eligible-data rule', ({ input, expected }) => {
    expect(isCreateTaskButtonEnabled(input)).toBe(expected);
  });
});
