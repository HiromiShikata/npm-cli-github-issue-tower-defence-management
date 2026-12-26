import {
  InTmuxByHumanDataRemoveStaleUseCase,
  InTmuxByHumanLiveIssueState,
} from './InTmuxByHumanDataRemoveStaleUseCase';
import { InTmuxByHumanData } from './GenerateInTmuxByHumanDataUseCase';

const url = (number: number): string =>
  `https://github.com/example-org/example-repo/issues/${number}`;

const makeData = (): InTmuxByHumanData => ({
  v1: [
    { story: 'Alpha', urls: [url(1), url(2)] },
    { story: 'Empty after filtering', urls: [url(3)] },
  ],
  v2: [
    {
      story: 'Alpha',
      urls: [
        { url: url(1), title: 'One' },
        { url: url(2), title: 'Two' },
      ],
    },
    { story: 'Empty after filtering', urls: [{ url: url(3), title: 'Three' }] },
  ],
  v3: {
    version: 3,
    overviewUrl: 'https://github.com/orgs/example-org/projects/1',
    tdpmConsoleUrl: 'https://console.example.test/projects/example',
    groups: [
      {
        story: 'Alpha',
        urls: [
          { url: url(1), title: 'One' },
          { url: url(2), title: 'Two' },
        ],
      },
      {
        story: 'Empty after filtering',
        urls: [{ url: url(3), title: 'Three' }],
      },
    ],
  },
  v4: {
    version: 4,
    overviewUrl: 'https://github.com/orgs/example-org/projects/1',
    tdpmConsoleUrl: 'https://console.example.test/projects/example?k=test',
    newIssueUrl: 'https://github.com/example-org/example-repo/issues/new',
    groups: [
      {
        story: 'Alpha',
        sessions: [
          { name: url(1), description: 'One' },
          { name: url(2), description: 'Two' },
        ],
      },
      {
        story: 'Empty after filtering',
        sessions: [{ name: url(3), description: 'Three' }],
      },
    ],
  },
});

const liveState = (
  issueUrl: string,
  overrides: Partial<InTmuxByHumanLiveIssueState> = {},
): InTmuxByHumanLiveIssueState => ({
  url: issueUrl,
  isClosed: false,
  statusName: 'In Tmux by human',
  ...overrides,
});

describe('InTmuxByHumanDataRemoveStaleUseCase', () => {
  const useCase = new InTmuxByHumanDataRemoveStaleUseCase();

  it.each([
    [
      'a different status',
      liveState(url(2), { statusName: 'Awaiting Workspace' }),
    ],
    ['a null status', liveState(url(2), { statusName: null })],
    ['a closed issue', liveState(url(2), { isClosed: true })],
  ])('removes an issue with %s', (_caseName, state) => {
    const result = useCase.run({
      data: makeData(),
      liveIssueStates: new Map([
        [url(1), liveState(url(1))],
        [url(2), state],
        [url(3), liveState(url(3), { statusName: 'Done' })],
      ]),
    });

    expect(result.v1).toEqual([{ story: 'Alpha', urls: [url(1)] }]);
    expect(result.v2[0].urls).toEqual([{ url: url(1), title: 'One' }]);
    expect(result.v3?.groups).toEqual([
      { story: 'Alpha', urls: [{ url: url(1), title: 'One' }] },
    ]);
    expect(result.v4?.groups).toEqual([
      { story: 'Alpha', sessions: [{ name: url(1), description: 'One' }] },
    ]);
  });

  it.each([['an unknown live state', null]])(
    'keeps an issue with %s',
    (_caseName, state) => {
      const result = useCase.run({
        data: makeData(),
        liveIssueStates: new Map([
          [url(1), liveState(url(1))],
          [url(2), state],
          [url(3), liveState(url(3), { statusName: 'Done' })],
        ]),
      });

      expect(result.v1).toEqual([{ story: 'Alpha', urls: [url(1), url(2)] }]);
      expect(result.v2[0].urls).toEqual([
        { url: url(1), title: 'One' },
        { url: url(2), title: 'Two' },
      ]);
      expect(result.v3?.groups[0].urls).toEqual([
        { url: url(1), title: 'One' },
        { url: url(2), title: 'Two' },
      ]);
      expect(result.v4?.groups[0].sessions).toEqual([
        { name: url(1), description: 'One' },
        { name: url(2), description: 'Two' },
      ]);
    },
  );

  it('preserves order and keeps every eligible representation', () => {
    const data = makeData();
    const result = useCase.run({
      data,
      liveIssueStates: new Map([
        [url(1), liveState(url(1))],
        [url(2), liveState(url(2))],
        [url(3), liveState(url(3))],
      ]),
    });

    expect(result).toEqual(data);
  });

  it.each([
    ['v3', { ...makeData(), v3: null, v4: null }],
    ['v4', { ...makeData(), v3: null, v4: null }],
  ])('preserves null optional data for %s', (_name, data) => {
    const states = new Map(
      [1, 2, 3].map((number) => [url(number), liveState(url(number))]),
    );
    expect(useCase.run({ data, liveIssueStates: states })).toMatchObject({
      v3: null,
      v4: null,
    });
  });

  it('throws naming a URL whose live state is missing', () => {
    expect(() =>
      useCase.run({
        data: makeData(),
        liveIssueStates: new Map([[url(1), liveState(url(1))]]),
      }),
    ).toThrow(url(2));
  });
});
