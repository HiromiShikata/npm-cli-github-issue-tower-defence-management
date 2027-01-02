/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ProjectItemTitleEditor } from './ProjectItemTitleEditor';

const renderEditor = (title: string, onRename: (value: string) => void) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(<ProjectItemTitleEditor title={title} onRename={onRename} />),
  );
  return { container, root };
};

describe('ProjectItemTitleEditor', () => {
  it.each([
    { key: 'Enter', name: 'saving', expectedEditing: true },
    { key: 'Escape', name: 'closing', expectedEditing: true },
  ])(
    'does not finish $name while an IME composition is active',
    ({ key, expectedEditing }) => {
      const onRename = vi.fn();
      const { container, root } = renderEditor('Original issue', onRename);
      container
        .querySelector<HTMLButtonElement>('[aria-label="Edit title"]')
        ?.click();
      const input = container.querySelector<HTMLInputElement>(
        'input[aria-label="Edit title"]',
      );
      expect(input).not.toBeNull();
      act(() => {
        input?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            isComposing: true,
          }),
        );
      });
      expect(onRename).not.toHaveBeenCalled();
      expect(
        container.querySelector('input[aria-label="Edit title"]') !== null,
      ).toBe(expectedEditing);
      root.unmount();
      container.remove();
    },
  );

  it('does not save on the Enter that ends an IME composition in Safari', () => {
    const onRename = vi.fn();
    const { container, root } = renderEditor('Original issue', onRename);
    container
      .querySelector<HTMLButtonElement>('[aria-label="Edit title"]')
      ?.click();
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Edit title"]',
    );
    expect(input).not.toBeNull();
    act(() => {
      input?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 229,
          bubbles: true,
          isComposing: false,
        }),
      );
    });
    expect(onRename).not.toHaveBeenCalled();
    expect(
      container.querySelector('input[aria-label="Edit title"]') !== null,
    ).toBe(true);
    root.unmount();
    container.remove();
  });

  it.each([
    {
      name: 'changed title',
      value: '  Renamed issue  ',
      expected: 'Renamed issue',
      calls: 1,
    },
    { name: 'empty title', value: '', expected: undefined, calls: 0 },
    { name: 'whitespace title', value: '   ', expected: undefined, calls: 0 },
    {
      name: 'unchanged title',
      value: 'Original issue',
      expected: undefined,
      calls: 0,
    },
  ])('handles Enter for $name', ({ value, expected, calls }) => {
    const onRename = vi.fn();
    const { container, root } = renderEditor('Original issue', onRename);
    container
      .querySelector<HTMLButtonElement>('[aria-label="Edit title"]')
      ?.click();
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Edit title"]',
    );
    expect(input).not.toBeNull();
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    act(() => {
      valueSetter?.call(input, value);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
      input?.dispatchEvent(new Event('change', { bubbles: true }));
      input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    expect(onRename).toHaveBeenCalledTimes(calls);
    expect(onRename.mock.calls).toEqual(
      expected === undefined ? [] : [[expected]],
    );
    expect(
      container.querySelector('input[aria-label="Edit title"]'),
    ).toBeNull();
    root.unmount();
    container.remove();
  });

  it('closes on Escape and Cancel without renaming', () => {
    const onRename = vi.fn();
    const { container, root } = renderEditor('Original issue', onRename);
    container
      .querySelector<HTMLButtonElement>('[aria-label="Edit title"]')
      ?.click();
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Edit title"]',
    );
    expect(input?.value).toBe('Original issue');
    act(() =>
      input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    );
    expect(
      container.querySelector('input[aria-label="Edit title"]'),
    ).toBeNull();
    container
      .querySelector<HTMLButtonElement>('[aria-label="Edit title"]')
      ?.click();
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (button) => button.textContent === 'Save',
      ),
    ).toBe(true);
    Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent === 'Cancel')
      ?.click();
    expect(onRename).not.toHaveBeenCalled();
    root.unmount();
    container.remove();
  });
});
