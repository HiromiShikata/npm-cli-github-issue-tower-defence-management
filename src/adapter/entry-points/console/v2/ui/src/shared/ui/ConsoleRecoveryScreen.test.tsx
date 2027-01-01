/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ConsoleRecoveryScreen } from './ConsoleRecoveryScreen';

describe('ConsoleRecoveryScreen', () => {
  it('renders the recovery operations in order and invokes each handler', () => {
    const onOpenV1 = vi.fn();
    const onReload = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <ConsoleRecoveryScreen onOpenV1={onOpenV1} onReload={onReload} />,
      );
    });

    expect(
      [...container.querySelectorAll('button')].map(
        (button) => button.textContent,
      ),
    ).toEqual(['Open V1', 'Reload']);
    act(() => {
      container.querySelectorAll('button')[0]?.click();
      container.querySelectorAll('button')[1]?.click();
    });
    expect(onOpenV1).toHaveBeenCalledOnce();
    expect(onReload).toHaveBeenCalledOnce();
    act(() => root.unmount());
    container.remove();
  });
});
