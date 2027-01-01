import { parseClientDiagnosticBatch } from './clientDiagnostics';

const envelope = {
  at: '2026-12-25T00:00:00.000Z',
  pageLoadId: 'page-load-1',
  bundleVersion: '2.293.0',
};

const displayTimingEvent = (fields: Record<string, unknown>) => ({
  events: [
    {
      ...envelope,
      type: 'page_display_timing',
      surface: 'list',
      origin: 'page_open',
      outcome: 'shown',
      elapsedMs: 120,
      hiddenMs: 0,
      online: true,
      ...fields,
    },
  ],
});

const withoutField = (fieldName: string) => {
  const event: Record<string, unknown> = {
    ...displayTimingEvent({}).events[0],
  };
  delete event[fieldName];
  return { events: [event] };
};

describe('client diagnostics accept page display timing events', () => {
  it.each([
    { name: 'surface list', body: displayTimingEvent({ surface: 'list' }) },
    {
      name: 'surface detail_body',
      body: displayTimingEvent({ surface: 'detail_body' }),
    },
    {
      name: 'surface detail_comments',
      body: displayTimingEvent({ surface: 'detail_comments' }),
    },
    {
      name: 'origin page_open',
      body: displayTimingEvent({ origin: 'page_open' }),
    },
    {
      name: 'origin row_press',
      body: displayTimingEvent({ origin: 'row_press' }),
    },
    {
      name: 'outcome shown',
      body: displayTimingEvent({ outcome: 'shown' }),
    },
    {
      name: 'outcome left_before_shown',
      body: displayTimingEvent({ outcome: 'left_before_shown' }),
    },
    {
      name: 'online false',
      body: displayTimingEvent({ online: false }),
    },
  ])('$name is accepted', ({ body }) => {
    expect(parseClientDiagnosticBatch(body).ok).toBe(true);
  });

  it.each([
    {
      name: 'a complete event with all six items',
      body: displayTimingEvent({}),
      ok: true,
    },
    { name: 'a missing surface', body: withoutField('surface'), ok: false },
    { name: 'a missing origin', body: withoutField('origin'), ok: false },
    { name: 'a missing outcome', body: withoutField('outcome'), ok: false },
    { name: 'a missing elapsedMs', body: withoutField('elapsedMs'), ok: false },
    { name: 'a missing hiddenMs', body: withoutField('hiddenMs'), ok: false },
    { name: 'a missing online', body: withoutField('online'), ok: false },
    {
      name: 'a surface outside the list',
      body: displayTimingEvent({ surface: 'header' }),
      ok: false,
    },
    {
      name: 'an origin outside the list',
      body: displayTimingEvent({ origin: 'guessed_origin' }),
      ok: false,
    },
    {
      name: 'an outcome outside the list',
      body: displayTimingEvent({ outcome: 'guessed_outcome' }),
      ok: false,
    },
    {
      name: 'an elapsedMs that is a string',
      body: displayTimingEvent({ elapsedMs: '120' }),
      ok: false,
    },
    {
      name: 'an elapsedMs that is not an integer',
      body: displayTimingEvent({ elapsedMs: 120.5 }),
      ok: false,
    },
    {
      name: 'a negative elapsedMs',
      body: displayTimingEvent({ elapsedMs: -1 }),
      ok: false,
    },
    {
      name: 'a hiddenMs that is a string',
      body: displayTimingEvent({ hiddenMs: '0' }),
      ok: false,
    },
    {
      name: 'an online that is not a boolean',
      body: displayTimingEvent({ online: 'yes' }),
      ok: false,
    },
    {
      name: 'a title field, which the event must never carry',
      body: displayTimingEvent({ title: 'Issue title' }),
      ok: false,
    },
  ])('$name', ({ body, ok }) => {
    expect(parseClientDiagnosticBatch(body).ok).toBe(ok);
  });
});
