import { render } from '@testing-library/react';
import type { ConsoleCrossReferenceSource } from '../../logic/types';
import {
  ConsoleCrossReferenceList,
  crossReferenceIconKind,
} from './ConsoleCrossReferenceList';

const source = (
  overrides: Partial<ConsoleCrossReferenceSource>,
): ConsoleCrossReferenceSource => ({
  kind: 'issue',
  repositoryNameWithOwner: 'owner/example-repo',
  number: 5,
  title: 'Example title',
  state: 'open',
  stateReason: null,
  url: 'https://github.com/owner/example-repo/issues/5',
  ...overrides,
});

describe('crossReferenceIconKind', () => {
  it.each([
    {
      name: 'open issue',
      source: source({ state: 'open' }),
      expected: 'open-issue',
    },
    {
      name: 'completed issue',
      source: source({ state: 'closed', stateReason: 'completed' }),
      expected: 'completed-issue',
    },
    {
      name: 'not planned issue',
      source: source({ state: 'closed', stateReason: 'not_planned' }),
      expected: 'not-planned-issue',
    },
    {
      name: 'closed issue without a completed reason',
      source: source({ state: 'closed', stateReason: null }),
      expected: 'not-planned-issue',
    },
    {
      name: 'open pull request',
      source: source({ kind: 'pull_request', state: 'open' }),
      expected: 'open-pull-request',
    },
    {
      name: 'merged pull request',
      source: source({ kind: 'pull_request', state: 'merged' }),
      expected: 'merged-pull-request',
    },
    {
      name: 'closed unmerged pull request',
      source: source({ kind: 'pull_request', state: 'closed' }),
      expected: 'closed-pull-request',
    },
  ])('maps $name to its icon kind', ({ source: input, expected }) => {
    expect(crossReferenceIconKind(input)).toBe(expected);
  });
});

describe('ConsoleCrossReferenceList', () => {
  it('renders nothing when there are no references', () => {
    const { container } = render(
      <ConsoleCrossReferenceList
        references={[]}
        currentNameWithOwner="owner/example-repo"
        now={Date.parse('2026-01-03T00:00:00Z')}
      />,
    );
    expect(container.querySelector('ul')).toBeNull();
  });

  it('renders label, title, time and an external link for each reference', () => {
    const { getAllByRole, getByText } = render(
      <ConsoleCrossReferenceList
        references={[
          {
            referencedAt: '2026-01-01T00:00:10Z',
            source: source({ number: 9, title: 'Same repository issue' }),
          },
          {
            referencedAt: '2026-01-01T00:00:20Z',
            source: source({
              repositoryNameWithOwner: 'other-owner/other-repo',
              number: 3,
              kind: 'pull_request',
              state: 'merged',
              title: 'Other repository pull request',
              url: 'https://github.com/other-owner/other-repo/pull/3',
            }),
          },
        ]}
        currentNameWithOwner="owner/example-repo"
        now={Date.parse('2026-01-03T00:00:00Z')}
      />,
    );
    const links = getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute('href')).toBe(
      'https://github.com/owner/example-repo/issues/5',
    );
    expect(links[0]?.getAttribute('target')).toBe('_blank');
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(getByText('#9')).toBeTruthy();
    expect(getByText('Same repository issue')).toBeTruthy();
    expect(getByText('other-repo#3')).toBeTruthy();
  });
});
