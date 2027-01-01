import { latestCommentExcerptBeforeNoticeOf } from './inboundTriage';

describe('latest comment excerpt before a notice', () => {
  const noticeSentAtIso = '2026-12-25T08:31:00Z';

  it.each([
    {
      title: 'picks the newest record before the notice that contains the name',
      records: [
        {
          createdAtIso: '2026-12-25T08:00:00Z',
          body: 'Sample Shop asked for a visit',
        },
        {
          createdAtIso: '2026-12-25T08:20:00Z',
          body: 'Sample Shop asked for a visit today',
        },
        {
          createdAtIso: '2026-12-25T08:40:00Z',
          body: 'Sample Shop after the notice',
        },
        { createdAtIso: '2026-12-25T08:25:00Z', body: 'unrelated record' },
      ],
      name: 'Sample Shop',
      expected:
        'comment recorded at 2026-12-25T08:20:00Z: Sample Shop asked for a visit today',
    },
    {
      title: 'matches a name whose whitespace differs in the record',
      records: [
        { createdAtIso: '2026-12-25T08:10:00Z', body: 'Sample   Shop asked' },
      ],
      name: 'Sample Shop',
      expected: 'comment recorded at 2026-12-25T08:10:00Z: Sample   Shop asked',
    },
    {
      title: 'returns null when no record before the notice contains the name',
      records: [
        { createdAtIso: '2026-12-25T08:40:00Z', body: 'Sample Shop later' },
      ],
      name: 'Sample Shop',
      expected: null,
    },
  ])('$title', ({ records, name, expected }) => {
    expect(
      latestCommentExcerptBeforeNoticeOf(records, name, noticeSentAtIso),
    ).toEqual(expected);
  });

  it('centers the window on a whitespace-different name found past character 400', () => {
    const body = `${'x'.repeat(450)}Sample   Shop${'y'.repeat(100)}`;
    const excerpt = latestCommentExcerptBeforeNoticeOf(
      [{ createdAtIso: '2026-12-25T08:10:00Z', body }],
      'Sample Shop',
      noticeSentAtIso,
    );

    const snippet = excerpt?.replace(/^comment recorded at \S+: /, '') ?? '';
    expect(snippet.length).toBeLessThanOrEqual(400);
    expect(snippet).toContain('Sample   Shop');
  });

  it('keeps at most 400 characters of the record around the name', () => {
    const body = `${'x'.repeat(500)}Sample Shop${'y'.repeat(500)}`;
    const excerpt = latestCommentExcerptBeforeNoticeOf(
      [{ createdAtIso: '2026-12-25T08:10:00Z', body }],
      'Sample Shop',
      noticeSentAtIso,
    );

    const snippet = excerpt?.replace(/^comment recorded at \S+: /, '') ?? '';
    expect(snippet.length).toBeLessThanOrEqual(400);
    expect(snippet).toContain('Sample Shop');
  });
});
