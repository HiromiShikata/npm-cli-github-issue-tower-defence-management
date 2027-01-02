import { act, renderHook } from '@testing-library/react';

import { recordClientDiagnostic } from '../lib/clientDiagnostics';
import {
  showConsoleDisplayTimingAfterPaint,
  startConsoleDisplayTimingAtRowPress,
  useConsoleDisplayTimingPageOpen,
} from './useConsoleDisplayTiming';

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

type DisplayTimingRecord = {
  type: 'page_display_timing';
  surface: 'list' | 'detail_body' | 'detail_comments';
  origin: 'page_open' | 'row_press';
  outcome: 'shown' | 'left_before_shown';
  elapsedMs: number;
  hiddenMs: number;
  online: boolean;
};

const diagnosticRecords = (): DisplayTimingRecord[] =>
  jest
    .mocked(recordClientDiagnostic)
    .mock.calls.map(([record]) => record as DisplayTimingRecord);

describe('useConsoleDisplayTiming', () => {
  let nowMs = 0;
  let online = true;

  beforeEach(() => {
    jest.clearAllMocks();
    document.head.innerHTML = '';
    nowMs = 0;
    online = true;
    jest.spyOn(performance, 'now').mockImplementation(() => nowMs);
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => online,
    });
    window.requestAnimationFrame = jest.fn((callback) => {
      callback(nowMs);
      return 1;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    { name: 'without a feature flag', content: null },
    {
      name: 'with cached first navigation disabled',
      content: '{"consoleCachedFirstNavigation":false}',
    },
    {
      name: 'with cached first navigation enabled',
      content: '{"consoleCachedFirstNavigation":true}',
    },
  ])(
    '$name records display timing for every required surface',
    ({ content }) => {
      if (content !== null) {
        const meta = document.createElement('meta');
        meta.name = 'console-feature-flags';
        meta.content = content;
        document.head.append(meta);
      }

      renderHook(() => useConsoleDisplayTimingPageOpen(false));

      nowMs = 120;
      act(() => {
        showConsoleDisplayTimingAfterPaint('list');
      });

      nowMs = 200;
      act(() => {
        startConsoleDisplayTimingAtRowPress();
      });

      online = false;
      nowMs = 230;
      act(() => {
        showConsoleDisplayTimingAfterPaint('detail_body');
      });

      online = true;
      nowMs = 260;
      act(() => {
        showConsoleDisplayTimingAfterPaint('detail_comments');
      });

      nowMs = 300;
      renderHook(() => useConsoleDisplayTimingPageOpen(true));
      nowMs = 340;
      act(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
      });

      expect(diagnosticRecords()).toEqual([
        {
          type: 'page_display_timing',
          surface: 'list',
          origin: 'page_open',
          outcome: 'shown',
          elapsedMs: 120,
          hiddenMs: 0,
          online: true,
        },
        {
          type: 'page_display_timing',
          surface: 'detail_body',
          origin: 'row_press',
          outcome: 'shown',
          elapsedMs: 30,
          hiddenMs: 0,
          online: false,
        },
        {
          type: 'page_display_timing',
          surface: 'detail_comments',
          origin: 'row_press',
          outcome: 'shown',
          elapsedMs: 60,
          hiddenMs: 0,
          online: true,
        },
        {
          type: 'page_display_timing',
          surface: 'detail_body',
          origin: 'page_open',
          outcome: 'left_before_shown',
          elapsedMs: 340,
          hiddenMs: 0,
          online: true,
        },
        {
          type: 'page_display_timing',
          surface: 'detail_comments',
          origin: 'page_open',
          outcome: 'left_before_shown',
          elapsedMs: 340,
          hiddenMs: 0,
          online: true,
        },
      ]);

      for (const record of diagnosticRecords()) {
        expect(record).not.toHaveProperty('title');
        expect(record).not.toHaveProperty('body');
      }
    },
  );
});
