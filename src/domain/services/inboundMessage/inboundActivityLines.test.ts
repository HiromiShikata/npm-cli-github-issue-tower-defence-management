import { parseInboundActivityLines } from './inboundActivityLines';

describe('parseInboundActivityLines', () => {
  it('parses valid records and ignores blank lines', () => {
    expect(
      parseInboundActivityLines(
        '\n{"at":"2026-12-13T00:00:00.000Z","issueUrl":"https://github.com/o/r/issues/1","host":"work.example.com"}\n  \n',
      ),
    ).toEqual({
      records: [
        {
          at: '2026-12-13T00:00:00.000Z',
          issueUrl: 'https://github.com/o/r/issues/1',
          host: 'work.example.com',
        },
      ],
      problems: [],
    });
  });

  it.each([
    { name: 'malformed JSON', line: '{', lineNumber: 1 },
    {
      name: 'missing fields',
      line: '{"at":"2026-12-13T00:00:00Z"}',
      lineNumber: 1,
    },
    {
      name: 'non-UTC timestamp',
      line: '{"at":"2026-12-13T00:00:00.000+09:00","issueUrl":"https://github.com/o/r/issues/1","host":"work.example.com"}',
      lineNumber: 1,
    },
    {
      name: 'bad issue URL',
      line: '{"at":"2026-12-13T00:00:00.000Z","issueUrl":"https://example.com/issues/1","host":"work.example.com"}',
      lineNumber: 1,
    },
    {
      name: 'empty host',
      line: '{"at":"2026-12-13T00:00:00.000Z","issueUrl":"https://github.com/o/r/issues/1","host":""}',
      lineNumber: 1,
    },
  ])('$name produces a problem naming its line', ({ line, lineNumber }) => {
    const result = parseInboundActivityLines(`${line}\n`);
    expect(result.records).toEqual([]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain(String(lineNumber));
  });
});
