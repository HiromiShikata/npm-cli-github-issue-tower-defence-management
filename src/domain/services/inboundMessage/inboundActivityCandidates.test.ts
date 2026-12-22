import { activityCandidatesOf } from './inboundActivityCandidates';
import type { InboundActivityRecord } from '../../entities/inboundMessage/InboundActivity';

const receivedAtIso = '2026-12-13T00:00:00.000Z';
const issue = (number: number): string =>
  `https://github.com/o/r/issues/${number}`;
const record = (
  at: string,
  issueUrl: string,
  host: string,
): InboundActivityRecord => ({ at, issueUrl, host });
const titles = new Map([
  [issue(1), 'One'],
  [issue(2), 'Two'],
  [issue(3), 'Three'],
  [issue(4), 'Four'],
  [issue(5), 'Five'],
  [issue(6), 'Six'],
  [issue(7), 'Seven'],
]);

const candidates = (
  records: readonly InboundActivityRecord[],
  senderAddress = 'sender@example.com',
  ownDomains: readonly string[] = [],
) =>
  activityCandidatesOf({
    receivedAtIso,
    senderAddress,
    ownDomains,
    records,
    titleByOpenIssueUrl: titles,
  });

describe('activityCandidatesOf', () => {
  it('includes both window boundaries and excludes records outside them', () => {
    expect(
      candidates([
        record('2026-12-12T23:30:00.000Z', issue(1), 'one.example.com'),
        record('2026-12-13T00:01:00.000Z', issue(2), 'two.example.com'),
        record('2026-12-12T23:29:59.999Z', issue(3), 'three.example.com'),
        record('2026-12-13T00:01:00.001Z', issue(4), 'four.example.com'),
      ]).map((candidate) => candidate.issueUrl),
    ).toEqual([issue(2), issue(1)]);
  });

  it.each([
    {
      name: 'includes receivedAt minus 30 minutes exactly',
      at: '2026-12-12T23:30:00.000Z',
      expectedIssueUrls: [issue(1)],
    },
    {
      name: 'excludes receivedAt minus 30 minutes minus 1 second',
      at: '2026-12-12T23:29:59.000Z',
      expectedIssueUrls: [],
    },
    {
      name: 'includes receivedAt plus 59 seconds',
      at: '2026-12-13T00:00:59.000Z',
      expectedIssueUrls: [issue(1)],
    },
    {
      name: 'includes receivedAt plus 60 seconds',
      at: '2026-12-13T00:01:00.000Z',
      expectedIssueUrls: [issue(1)],
    },
    {
      name: 'excludes receivedAt plus 61 seconds',
      at: '2026-12-13T00:01:01.000Z',
      expectedIssueUrls: [],
    },
  ])('handles activity window boundary: $name', ({ at, expectedIssueUrls }) => {
    expect(
      candidates([record(at, issue(1), 'unrelated.example.net')]).map(
        (candidate) => candidate.issueUrl,
      ),
    ).toEqual(expectedIssueUrls);
  });

  it('filters non-real hostnames and closed issues', () => {
    expect(
      candidates([
        record('2026-12-13T00:00:00Z', issue(1), 'real.example.com'),
        record('2026-12-13T00:00:01Z', issue(1), 'localhost'),
        record('2026-12-13T00:00:02Z', issue(1), '192.0.2.1'),
        record('2026-12-13T00:00:03Z', issue(99), 'closed.example.com'),
      ]),
    ).toEqual([
      {
        issueUrl: issue(1),
        title: 'One',
        hostnames: ['real.example.com'],
        hostnameTotal: 1,
        connectedToSenderDomain: true,
      },
    ]);
  });

  it.each([
    {
      sender: 'sender@example.co.jp',
      ownDomains: [],
      host: 'host.example.co.jp',
      connected: true,
    },
    {
      sender: 'sender@example.co.jp',
      ownDomains: ['example.co.jp'],
      host: 'host.example.co.jp',
      connected: false,
    },
    {
      sender: 'sender@gmail.com',
      ownDomains: [],
      host: 'host.gmail.com',
      connected: false,
    },
    {
      sender: 'sender@googlemail.com',
      ownDomains: [],
      host: 'host.googlemail.com',
      connected: false,
    },
  ])(
    'applies sender-domain exclusions for $sender',
    ({ sender, ownDomains, host, connected }) => {
      expect(
        candidates(
          [record('2026-12-13T00:00:00Z', issue(1), host)],
          sender,
          ownDomains,
        )[0].connectedToSenderDomain,
      ).toBe(connected);
    },
  );

  it('orders connected candidates first, then latest activity, then URL', () => {
    expect(
      candidates([
        record('2026-12-13T00:00:10Z', issue(1), 'unrelated.example.net'),
        record('2026-12-13T00:00:05Z', issue(2), 'host.example.com'),
        record('2026-12-13T00:00:20Z', issue(2), 'host.example.com'),
        record('2026-12-13T00:00:20Z', issue(3), 'other.example.net'),
      ]).map((candidate) => candidate.issueUrl),
    ).toEqual([issue(2), issue(3), issue(1)]);
  });

  it('shows at most six distinct hostnames with a matching hostname first', () => {
    const records = [
      'a.other.example.net',
      'b.other.example.net',
      'c.other.example.net',
      'd.other.example.net',
      'e.other.example.net',
      'f.other.example.net',
      'host.example.com',
    ].map((host, index) =>
      record(
        `2026-12-13T00:00:${String(index).padStart(2, '0')}Z`,
        issue(1),
        host,
      ),
    );
    const result = candidates(records)[0];
    expect(result.hostnames).toEqual([
      'host.example.com',
      'a.other.example.net',
      'b.other.example.net',
      'c.other.example.net',
      'd.other.example.net',
      'e.other.example.net',
    ]);
    expect(result.hostnameTotal).toBe(7);
  });
});
