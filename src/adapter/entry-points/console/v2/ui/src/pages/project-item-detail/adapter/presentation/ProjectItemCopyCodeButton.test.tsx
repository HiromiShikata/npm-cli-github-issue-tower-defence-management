/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectItemCopyCodeButton } from './ProjectItemCopyCodeButton';

describe('ProjectItemCopyCodeButton', () => {
  let container: HTMLDivElement;
  let root: Root;
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each([
    {
      name: 'copies the code and shows Copied',
      result: () => Promise.resolve(),
      text: 'Copied',
      ariaLabel: 'Code copied to clipboard',
    },
    {
      name: 'shows Copy failed when the clipboard rejects',
      result: () => Promise.reject(new Error('denied')),
      text: 'Copy failed',
      ariaLabel: 'Copying to the clipboard failed',
    },
  ])('$name', async ({ result, text, ariaLabel }) => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    writeText.mockImplementation(result);
    await act(async () => {
      root.render(<ProjectItemCopyCodeButton code="const a = 1;" />);
    });
    const button = container.querySelector('button');
    expect(button?.textContent).toBe('Copy code');
    await act(async () => {
      button?.click();
    });
    expect(writeText).toHaveBeenCalledWith('const a = 1;');
    expect(container.querySelector('button')?.textContent).toBe(text);
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe(
      ariaLabel,
    );
    consoleError.mockRestore();
  });
});
