import { renderHook, waitFor } from '@testing-library/react';
import * as React from 'react';
import { useConsoleProgressiveListRows } from './useConsoleProgressiveListRows';

jest.mock('react', () => {
  const actual = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    startTransition: jest.fn((callback: () => void) =>
      actual.startTransition(callback),
    ),
  };
});

describe('useConsoleProgressiveListRows', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps the initial twelve rows in the current task while completing remaining rows in a transition', async () => {
    const rows = Array.from({ length: 24 }, (_, index) => index);
    const rendered = renderHook(() => useConsoleProgressiveListRows(rows));

    jest.runOnlyPendingTimers();

    expect(rendered.result.current).toHaveLength(12);
    expect(React.startTransition).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(rendered.result.current).toHaveLength(24));
  });
});
