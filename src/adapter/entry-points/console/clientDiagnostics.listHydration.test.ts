import { parseClientDiagnosticBatch } from './clientDiagnostics';
import { CLIENT_DIAGNOSTIC_LIST_HYDRATION_PHASES } from './ui/src/features/console/logic/clientDiagnosticsContract';

const envelope = {
  at: '2026-12-25T00:00:00.000Z',
  pageLoadId: 'page-load-1',
  bundleVersion: '2.293.0',
};

const hydrationEvent = (fields: Record<string, unknown>) => ({
  events: [
    {
      ...envelope,
      type: 'list_hydration_progress',
      phase: 'open_started',
      elapsedMs: 3,
      storedRevisionPresent: false,
      activeTab: 'prs',
      ...fields,
    },
  ],
});

describe('client diagnostics accept list hydration progress events', () => {
  it.each(
    CLIENT_DIAGNOSTIC_LIST_HYDRATION_PHASES.map((phase) => ({
      name: `phase ${phase}`,
      body: hydrationEvent({ phase }),
      ok: true,
    })),
  )('$name is accepted', ({ body, ok }) => {
    expect(parseClientDiagnosticBatch(body).ok).toBe(ok);
  });

  it.each([
    {
      name: 'a valid phase with its fields',
      body: hydrationEvent({}),
      ok: true,
    },
    {
      name: 'a phase outside the list',
      body: hydrationEvent({ phase: 'guessed_phase' }),
      ok: false,
    },
    {
      name: 'a storedRevisionPresent that is not a boolean',
      body: hydrationEvent({ storedRevisionPresent: 'yes' }),
      ok: false,
    },
    {
      name: 'an activeTab longer than the allowed length',
      body: hydrationEvent({ activeTab: 'x'.repeat(200) }),
      ok: false,
    },
  ])('$name', ({ body, ok }) => {
    expect(parseClientDiagnosticBatch(body).ok).toBe(ok);
  });
});
