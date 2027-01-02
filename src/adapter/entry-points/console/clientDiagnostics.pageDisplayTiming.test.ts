import { parseClientDiagnosticBatch } from './clientDiagnostics';
import { createClientDiagnosticEvent } from './ui/src/features/console/logic/clientDiagnosticEventWriter';
import { CLIENT_DIAGNOSTIC_SOURCES } from './ui/src/features/console/logic/clientDiagnosticsContract';

describe('client diagnostics accept page display timing events', () => {
  it.each(CLIENT_DIAGNOSTIC_SOURCES)(
    'accepts a page display timing event from %s',
    (source) => {
      const event = createClientDiagnosticEvent(
        {
          type: 'page_display_timing',
          source,
          surface: 'detail_comments',
          origin: 'row_press',
          outcome: 'shown',
          elapsedMs: 120,
          hiddenMs: 15,
          online: true,
        },
        {
          pageLoadId: 'page-load-1',
          bundleVersion: '2.293.0',
          now: () => new Date('2026-12-25T00:00:00.000Z'),
          createId: () => 'event-1',
        },
      );
      const wire = Object.fromEntries(
        Object.entries(event).filter(([key]) => key !== 'id'),
      );

      expect(parseClientDiagnosticBatch({ events: [wire] }).ok).toBe(true);
    },
  );
});
