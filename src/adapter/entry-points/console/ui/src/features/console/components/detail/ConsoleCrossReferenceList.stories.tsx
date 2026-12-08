import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ConsoleCrossReference } from '../../logic/types';
import { ConsoleCrossReferenceList } from './ConsoleCrossReferenceList';

const NOW = Date.parse('2026-01-03T00:00:00Z');

const reference = (
  overrides: Partial<ConsoleCrossReference['source']> & {
    referencedAt: string;
  },
): ConsoleCrossReference => {
  const { referencedAt, ...source } = overrides;
  return {
    referencedAt,
    source: {
      kind: 'issue',
      repositoryNameWithOwner: 'owner/example-repo',
      number: 3981,
      title: 'Example issue title that is long enough to be truncated',
      state: 'open',
      stateReason: null,
      url: 'https://github.com/owner/example-repo/issues/3981',
      ...source,
    },
  };
};

const meta: Meta<typeof ConsoleCrossReferenceList> = {
  title: 'Console/ConsoleCrossReferenceList',
  component: ConsoleCrossReferenceList,
  args: {
    currentNameWithOwner: 'owner/example-repo',
    now: NOW,
    references: [],
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleCrossReferenceList>;

export const MixedSources: Story = {
  args: {
    references: [
      reference({
        referencedAt: '2026-01-01T00:00:10Z',
        number: 3981,
        state: 'open',
      }),
      reference({
        referencedAt: '2026-01-01T00:05:00Z',
        number: 3982,
        state: 'closed',
        stateReason: 'completed',
        title: 'Closed as completed',
      }),
      reference({
        referencedAt: '2026-01-01T01:00:00Z',
        number: 3983,
        state: 'closed',
        stateReason: 'not_planned',
        title: 'Closed as not planned',
      }),
      reference({
        referencedAt: '2026-01-02T00:00:00Z',
        kind: 'pull_request',
        repositoryNameWithOwner: 'other-owner/other-repo',
        number: 3977,
        state: 'merged',
        title: 'Merged pull request in another repository',
        url: 'https://github.com/other-owner/other-repo/pull/3977',
      }),
    ],
  },
};

export const PullRequestStates: Story = {
  args: {
    references: [
      reference({
        referencedAt: '2026-01-01T00:00:10Z',
        kind: 'pull_request',
        number: 3984,
        state: 'open',
        title: 'Open pull request',
      }),
      reference({
        referencedAt: '2026-01-01T00:00:20Z',
        kind: 'pull_request',
        number: 3985,
        state: 'closed',
        title: 'Closed pull request',
      }),
    ],
  },
};

export const Empty: Story = {
  args: {
    references: [],
  },
};
