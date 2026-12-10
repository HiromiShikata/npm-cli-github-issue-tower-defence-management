import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ConsoleFieldOption, ConsoleStoryEntry } from '../../logic/types';
import {
  IssueCreateModalDialog,
  type IssueCreateModalDialogProps,
  type IssueCreateProjectSwitcher,
} from './IssueCreateModalDialog';

class MockFileReader {
  result: string | null = null;
  onloadend: (() => void) | null = null;
  readAsDataURL(file: File): void {
    this.result = `data:${file.type};base64,dGVzdA==`;
    this.onloadend?.();
  }
}

beforeAll(() => {
  global.FileReader = MockFileReader as unknown as typeof FileReader;
});

const makeStory = (storyName: string, storyOptionId: string) => ({
  storyName,
  storyOptionId,
  color: 'BLUE' as const,
  description: '',
  openItemCount: 1,
  storyViewUrl: null,
  items: [],
});

const alphaStories: ConsoleStoryEntry[] = [
  makeStory('S', 'alpha-s'),
  makeStory('alpha only story', 'alpha-only'),
];
const alphaAgents: ConsoleFieldOption[] = [
  { id: 'alpha-developer', name: 'developer', color: 'BLUE' },
  { id: 'alpha-chore', name: 'chore', color: 'GRAY' },
];
const gammaStoriesWithSame: ConsoleStoryEntry[] = [
  makeStory('S', 'gamma-s'),
  makeStory('gamma only story', 'gamma-only'),
];
const gammaAgentsWithSame: ConsoleFieldOption[] = [
  { id: 'gamma-developer', name: 'developer', color: 'BLUE' },
  { id: 'gamma-reviewer', name: 'pr-reviewer', color: 'GRAY' },
];
const gammaStoriesWithout: ConsoleStoryEntry[] = [
  makeStory('gamma only story', 'gamma-only'),
  makeStory('gamma other story', 'gamma-other'),
];
const gammaAgentsWithout: ConsoleFieldOption[] = [
  { id: 'gamma-reviewer', name: 'pr-reviewer', color: 'GRAY' },
  { id: 'gamma-chore-x', name: 'janitor', color: 'GRAY' },
];

const makeSwitcher = (
  overrides: Partial<IssueCreateProjectSwitcher> = {},
): IssueCreateProjectSwitcher => ({
  pjcodes: ['alpha', 'beta', 'gamma'],
  disabledPjcodes: [],
  selectedPjcode: 'alpha',
  isLoadingOptions: false,
  loadError: null,
  onSelectProject: jest.fn(),
  ...overrides,
});

const makeProps = (
  overrides: Partial<IssueCreateModalDialogProps> = {},
): IssueCreateModalDialogProps => ({
  storyEntries: alphaStories,
  agentOptions: alphaAgents,
  initialDestination: 'project',
  onSubmitProject: jest.fn().mockResolvedValue(undefined),
  onClose: jest.fn(),
  projectSwitcher: makeSwitcher(),
  ...overrides,
});

const pickProject = (from: string, to: string): void => {
  fireEvent.click(screen.getByRole('button', { name: `Project ${from}` }));
  const menu = screen.getByRole('menu', { name: 'Select project' });
  fireEvent.click(within(menu).getByRole('menuitem', { name: `${to}` }));
};

const pressed = (name: string): string | null =>
  screen.getByRole('button', { name }).getAttribute('aria-pressed');

describe('IssueCreateModalDialog project switcher rapid switching', () => {
  const cases = [
    {
      name: 'selects the same-named Story and Agent again when the third project has them',
      storyEntries: gammaStoriesWithSame,
      agentOptions: gammaAgentsWithSame,
      expectedStory: 'S',
      expectedAgent: 'developer',
      expectedStoryName: 'S',
      expectedAgentOptionId: 'gamma-developer',
    },
    {
      name: 'selects nothing when the third project has neither the Story nor the Agent',
      storyEntries: gammaStoriesWithout,
      agentOptions: gammaAgentsWithout,
      expectedStory: null,
      expectedAgent: null,
      expectedStoryName: null,
      expectedAgentOptionId: null,
    },
  ];

  it.each(cases)(
    '$name after switching to a second project that has not loaded yet',
    async ({
      storyEntries,
      agentOptions,
      expectedStory,
      expectedAgent,
      expectedStoryName,
      expectedAgentOptionId,
    }) => {
      const onSubmitProject = jest.fn().mockResolvedValue(undefined);
      const switcher = makeSwitcher();
      const { rerender } = render(
        <IssueCreateModalDialog
          {...makeProps({ projectSwitcher: switcher, onSubmitProject })}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'S' }));
      fireEvent.click(screen.getByRole('button', { name: 'developer' }));
      fireEvent.change(screen.getByLabelText('Title'), {
        target: { value: 'Rapid switch task' },
      });

      pickProject('alpha', 'beta');
      rerender(
        <IssueCreateModalDialog
          {...makeProps({
            storyEntries: [],
            agentOptions: [],
            onSubmitProject,
            projectSwitcher: {
              ...switcher,
              selectedPjcode: 'beta',
              isLoadingOptions: true,
            },
          })}
        />,
      );

      pickProject('beta', 'gamma');
      rerender(
        <IssueCreateModalDialog
          {...makeProps({
            storyEntries: [],
            agentOptions: [],
            onSubmitProject,
            projectSwitcher: {
              ...switcher,
              selectedPjcode: 'gamma',
              isLoadingOptions: true,
            },
          })}
        />,
      );

      rerender(
        <IssueCreateModalDialog
          {...makeProps({
            storyEntries,
            agentOptions,
            onSubmitProject,
            projectSwitcher: { ...switcher, selectedPjcode: 'gamma' },
          })}
        />,
      );

      expect(pressed('No story')).toBe(
        expectedStory === null ? 'true' : 'false',
      );
      for (const entry of storyEntries) {
        expect(pressed(entry.storyName)).toBe(
          entry.storyName === expectedStory ? 'true' : 'false',
        );
      }
      for (const option of agentOptions) {
        expect(pressed(option.name)).toBe(
          option.name === expectedAgent ? 'true' : 'false',
        );
      }

      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      await screen.findByRole('button', { name: 'Create' });
      expect(onSubmitProject).toHaveBeenCalledWith(
        expect.objectContaining({
          storyName: expectedStoryName,
          agentOptionId: expectedAgentOptionId,
        }),
      );
    },
  );
});
