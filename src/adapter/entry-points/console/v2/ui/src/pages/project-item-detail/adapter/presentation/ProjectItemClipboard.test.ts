/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyTextToClipboard } from './ProjectItemClipboard';

const UNAVAILABLE_MESSAGE =
  'Copying to the clipboard is not available in this browser context.';
const FICTIONAL_TEXT = 'fictional text to copy';

type ClipboardState = 'present' | 'absent' | 'rejecting';

const setClipboard = (state: ClipboardState) => {
  const writeText =
    state === 'rejecting'
      ? vi.fn().mockRejectedValue(new Error('fictional denial'))
      : vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: state === 'absent' ? undefined : { writeText },
    configurable: true,
    writable: true,
  });
  return writeText;
};

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'clipboard', {
    value: undefined,
    configurable: true,
    writable: true,
  });
  Reflect.deleteProperty(document, 'execCommand');
});

describe('copyTextToClipboard', () => {
  it.each([
    {
      name: 'writes through the async clipboard when it is present',
      clipboard: 'present' as const,
      execCommandResult: false,
      expectedWriteCalls: 1,
      expectedExecCalls: 0,
      expectedError: null,
    },
    {
      name: 'falls back to the document selection when the async clipboard is absent',
      clipboard: 'absent' as const,
      execCommandResult: true,
      expectedWriteCalls: 0,
      expectedExecCalls: 1,
      expectedError: null,
    },
    {
      name: 'throws the unavailable message when the fallback command fails',
      clipboard: 'absent' as const,
      execCommandResult: false,
      expectedWriteCalls: 0,
      expectedExecCalls: 1,
      expectedError: UNAVAILABLE_MESSAGE,
    },
    {
      name: 'propagates a rejection of the async clipboard without a fallback',
      clipboard: 'rejecting' as const,
      execCommandResult: true,
      expectedWriteCalls: 1,
      expectedExecCalls: 0,
      expectedError: 'fictional denial',
    },
  ])(
    '$name',
    async ({
      clipboard,
      execCommandResult,
      expectedWriteCalls,
      expectedExecCalls,
      expectedError,
    }) => {
      const writeText = setClipboard(clipboard);
      const execCommand = vi.fn(() => execCommandResult);
      const copiedValues: (string | undefined)[] = [];
      Object.defineProperty(document, 'execCommand', {
        value: () => {
          copiedValues.push(
            document.querySelector('textarea')?.value ?? undefined,
          );
          return execCommand();
        },
        configurable: true,
        writable: true,
      });

      const outcome = copyTextToClipboard(FICTIONAL_TEXT);
      if (expectedError === null) {
        await expect(outcome).resolves.toBeUndefined();
      } else {
        await expect(outcome).rejects.toThrow(expectedError);
      }

      expect(writeText).toHaveBeenCalledTimes(expectedWriteCalls);
      expect(execCommand).toHaveBeenCalledTimes(expectedExecCalls);
      expect(copiedValues).toEqual(
        expectedExecCalls === 0 ? [] : [FICTIONAL_TEXT],
      );
      expect(document.querySelector('textarea')).toBeNull();
    },
  );
});
