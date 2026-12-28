/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ProjectItemMarkdownEditor } from './ProjectItemMarkdownEditor';

const renderEditor = (
  body: string,
  onSave: (value: string) => void,
  onCancel: () => void,
) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <ProjectItemMarkdownEditor
        body={body}
        onSave={onSave}
        onCancel={onCancel}
      />,
    ),
  );
  return { container, root };
};
const setText = (textarea: HTMLTextAreaElement, value: string) => {
  const valueSetter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value',
  )?.set;
  valueSetter?.call(textarea, value);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
};

describe('ProjectItemMarkdownEditor', () => {
  it.each([
    {
      name: 'Save button with changed text',
      value: 'changed body',
      key: undefined,
      saveCalls: 1,
      cancelCalls: 0,
    },
    {
      name: 'Save button with empty text',
      value: '',
      key: undefined,
      saveCalls: 0,
      cancelCalls: 1,
    },
    {
      name: 'Save button with whitespace text',
      value: '  ',
      key: undefined,
      saveCalls: 0,
      cancelCalls: 1,
    },
    {
      name: 'Save button with unchanged text',
      value: 'initial body',
      key: undefined,
      saveCalls: 0,
      cancelCalls: 1,
    },
    {
      name: 'Ctrl+Enter',
      value: 'changed body',
      key: { key: 'Enter', ctrlKey: true },
      saveCalls: 1,
      cancelCalls: 0,
    },
    {
      name: 'Meta+Enter',
      value: 'changed body',
      key: { key: 'Enter', metaKey: true },
      saveCalls: 1,
      cancelCalls: 0,
    },
  ])('$name', ({ value, key, saveCalls, cancelCalls }) => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    const { container, root } = renderEditor('initial body', onSave, onCancel);
    const textarea = container.querySelector('textarea');
    expect(textarea).not.toBeNull();
    act(() => {
      setText(textarea as HTMLTextAreaElement, value);
      key === undefined
        ? container.querySelector<HTMLButtonElement>('button')?.click()
        : textarea?.dispatchEvent(
            new KeyboardEvent('keydown', { ...key, bubbles: true }),
          );
    });
    expect(onSave).toHaveBeenCalledTimes(saveCalls);
    expect(onCancel).toHaveBeenCalledTimes(cancelCalls);
    saveCalls === 0
      ? expect(onSave).not.toHaveBeenCalled()
      : expect(onSave).toHaveBeenCalledWith(value);
    root.unmount();
    container.remove();
  });

  it('keeps plain Enter as a newline and uses Escape or Cancel to cancel', () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    const { container, root } = renderEditor('initial body', onSave, onCancel);
    const textarea = container.querySelector('textarea');
    expect(textarea?.value).toBe('initial body');
    act(() =>
      textarea?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      ),
    );
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    act(() =>
      textarea?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    );
    expect(onCancel).toHaveBeenCalledTimes(1);
    Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent === 'Cancel')
      ?.click();
    expect(onCancel).toHaveBeenCalledTimes(2);
    root.unmount();
    container.remove();
  });
});
