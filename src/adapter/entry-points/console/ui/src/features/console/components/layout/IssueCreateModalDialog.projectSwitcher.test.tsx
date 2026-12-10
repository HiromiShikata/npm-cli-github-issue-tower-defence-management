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

const acmeStories: ConsoleStoryEntry[] = [
  makeStory('regular / ops', 'acme-ops'),
  makeStory('regular / dev', 'acme-dev'),
];
const acmeAgents: ConsoleFieldOption[] = [
  { id: 'acme-agent-developer', name: 'developer', color: 'BLUE' },
  { id: 'acme-agent-chore', name: 'chore', color: 'GRAY' },
];
const betaStories: ConsoleStoryEntry[] = [
  makeStory('regular / ops', 'beta-ops'),
  makeStory('beta only story', 'beta-only'),
];
const betaAgents: ConsoleFieldOption[] = [
  { id: 'beta-agent-developer', name: 'developer', color: 'BLUE' },
  { id: 'beta-agent-reviewer', name: 'pr-reviewer', color: 'GRAY' },
];

const makeSwitcher = (
  overrides: Partial<IssueCreateProjectSwitcher> = {},
): IssueCreateProjectSwitcher => ({
  pjcodes: ['acme', 'beta', 'gamma'],
  disabledPjcodes: ['gamma'],
  selectedPjcode: 'acme',
  isLoadingOptions: false,
  loadError: null,
  onSelectProject: jest.fn(),
  ...overrides,
});

const makeProps = (
  overrides: Partial<IssueCreateModalDialogProps> = {},
): IssueCreateModalDialogProps => ({
  storyEntries: acmeStories,
  agentOptions: acmeAgents,
  initialDestination: 'project',
  onSubmitProject: jest.fn().mockResolvedValue(undefined),
  onClose: jest.fn(),
  projectSwitcher: makeSwitcher(),
  ...overrides,
});

const openMenu = (selectedPjcode = 'acme'): HTMLElement => {
  fireEvent.click(
    screen.getByRole('button', { name: `Project ${selectedPjcode}` }),
  );
  return screen.getByRole('menu', { name: 'Select project' });
};

const pressed = (name: string): string | null =>
  screen.getByRole('button', { name }).getAttribute('aria-pressed');

const attachFile = (file: File): void => {
  const input = document.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: [file],
    configurable: true,
  });
  fireEvent.change(input);
};

describe('IssueCreateModalDialog project switcher', () => {
  describe('trigger button', () => {
    it('replaces the Project pill with a button labelled by the selected pjcode', () => {
      render(<IssueCreateModalDialog {...makeProps()} />);

      const trigger = screen.getByRole('button', { name: 'Project acme' });
      expect(trigger).toHaveTextContent('acme ▾');
      expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
      expect(
        screen.queryByRole('button', { name: 'Project' }),
      ).not.toBeInTheDocument();
    });

    it('keeps the plain Project button when no projectSwitcher is given', () => {
      render(
        <IssueCreateModalDialog
          {...makeProps({ projectSwitcher: undefined })}
        />,
      );

      expect(screen.getByRole('button', { name: 'Project' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(
        screen.queryByRole('button', { name: 'Project acme' }),
      ).not.toBeInTheDocument();
    });

    it('keeps the Workflow destination button next to the switcher', () => {
      render(
        <IssueCreateModalDialog
          {...makeProps({ onSubmitWorkflow: jest.fn() })}
        />,
      );

      expect(
        screen.getByRole('button', { name: 'Workflow' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Project acme' }),
      ).toBeInTheDocument();
    });
  });

  describe('menu options', () => {
    it('does not show the menu before the trigger is clicked', () => {
      render(<IssueCreateModalDialog {...makeProps()} />);

      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('lists every pjcode as a menuitem in the menu portal', () => {
      render(<IssueCreateModalDialog {...makeProps()} />);

      const menu = openMenu();

      const items = within(menu).getAllByRole('menuitem');
      expect(items).toHaveLength(3);
      expect(items[0]).toHaveTextContent('acme');
      expect(items[1]).toHaveTextContent('beta');
      expect(items[2]).toHaveTextContent('gamma');
    });

    it('labels disabled projects with "disabled" and no other project', () => {
      render(<IssueCreateModalDialog {...makeProps()} />);

      const menu = openMenu();

      expect(
        within(menu).getByRole('menuitem', { name: /gamma.*disabled/i }),
      ).toBeInTheDocument();
      expect(
        within(menu).getByRole('menuitem', { name: /^acme$/ }),
      ).toBeInTheDocument();
      expect(
        within(menu).getByRole('menuitem', { name: /^beta$/ }),
      ).toBeInTheDocument();
    });

    it('renders the menu outside the dialog element', () => {
      render(<IssueCreateModalDialog {...makeProps()} />);

      const menu = openMenu();

      expect(
        screen.getByRole('dialog', { name: 'Create new task' }),
      ).not.toContainElement(menu);
    });
  });

  describe('selecting a project', () => {
    it('calls onSelectProject with the chosen pjcode and closes the menu', () => {
      const onSelectProject = jest.fn();
      render(
        <IssueCreateModalDialog
          {...makeProps({
            projectSwitcher: makeSwitcher({ onSelectProject }),
          })}
        />,
      );

      const menu = openMenu();
      fireEvent.click(within(menu).getByRole('menuitem', { name: /^beta$/ }));

      expect(onSelectProject).toHaveBeenCalledTimes(1);
      expect(onSelectProject).toHaveBeenCalledWith('beta');
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('can select a disabled project', () => {
      const onSelectProject = jest.fn();
      render(
        <IssueCreateModalDialog
          {...makeProps({
            projectSwitcher: makeSwitcher({ onSelectProject }),
          })}
        />,
      );

      const menu = openMenu();
      fireEvent.click(within(menu).getByRole('menuitem', { name: /gamma/ }));

      expect(onSelectProject).toHaveBeenCalledWith('gamma');
    });

    it('does nothing when the currently selected pjcode is clicked', () => {
      const onSelectProject = jest.fn();
      render(
        <IssueCreateModalDialog
          {...makeProps({
            projectSwitcher: makeSwitcher({ onSelectProject }),
          })}
        />,
      );

      const menu = openMenu();
      fireEvent.click(within(menu).getByRole('menuitem', { name: /^acme$/ }));

      expect(onSelectProject).not.toHaveBeenCalled();
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('calls onSelectProject again for the selected pjcode when loadError is set', () => {
      const onSelectProject = jest.fn();
      render(
        <IssueCreateModalDialog
          {...makeProps({
            projectSwitcher: makeSwitcher({
              selectedPjcode: 'beta',
              loadError: 'HTTP 500',
              onSelectProject,
            }),
          })}
        />,
      );

      const menu = openMenu('beta');
      fireEvent.click(within(menu).getByRole('menuitem', { name: /^beta$/ }));

      expect(onSelectProject).toHaveBeenCalledWith('beta');
    });

    it('shows the options passed by the parent after the switch', () => {
      const switcher = makeSwitcher();
      const { rerender } = render(
        <IssueCreateModalDialog
          {...makeProps({ projectSwitcher: switcher })}
        />,
      );
      expect(
        screen.getByRole('button', { name: 'regular / dev' }),
      ).toBeInTheDocument();

      rerender(
        <IssueCreateModalDialog
          {...makeProps({
            storyEntries: betaStories,
            agentOptions: betaAgents,
            projectSwitcher: { ...switcher, selectedPjcode: 'beta' },
          })}
        />,
      );

      expect(
        screen.getByRole('button', { name: 'Project beta' }),
      ).toHaveTextContent('beta ▾');
      expect(
        screen.getByRole('button', { name: 'beta only story' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'pr-reviewer' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'regular / dev' }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'chore' }),
      ).not.toBeInTheDocument();
    });
  });

  describe('draft preserved across a switch', () => {
    const switchToBeta = (
      rerender: (ui: React.ReactElement) => void,
      switcher: IssueCreateProjectSwitcher,
    ): void => {
      const menu = openMenu();
      fireEvent.click(within(menu).getByRole('menuitem', { name: /^beta$/ }));
      rerender(
        <IssueCreateModalDialog
          {...makeProps({
            storyEntries: betaStories,
            agentOptions: betaAgents,
            projectSwitcher: {
              ...switcher,
              selectedPjcode: 'beta',
              isLoadingOptions: true,
            },
          })}
        />,
      );
      rerender(
        <IssueCreateModalDialog
          {...makeProps({
            storyEntries: betaStories,
            agentOptions: betaAgents,
            projectSwitcher: { ...switcher, selectedPjcode: 'beta' },
          })}
        />,
      );
    };

    it('keeps the Title and Body typed before the switch', () => {
      const switcher = makeSwitcher();
      const { rerender } = render(
        <IssueCreateModalDialog
          {...makeProps({ projectSwitcher: switcher })}
        />,
      );
      fireEvent.change(screen.getByLabelText('Title'), {
        target: { value: 'Fix the thing' },
      });
      fireEvent.change(screen.getByLabelText('Body'), {
        target: { value: 'Details\nmore' },
      });

      switchToBeta(rerender, switcher);

      expect(screen.getByLabelText('Title')).toHaveValue('Fix the thing');
      expect(screen.getByLabelText('Body')).toHaveValue('Details\nmore');
    });

    it('keeps the chosen attachment across the switch', () => {
      const switcher = makeSwitcher();
      const { rerender } = render(
        <IssueCreateModalDialog
          {...makeProps({ projectSwitcher: switcher })}
        />,
      );
      attachFile(new File(['x'], 'evidence.txt', { type: 'text/plain' }));
      expect(screen.getByText('evidence.txt')).toBeInTheDocument();

      switchToBeta(rerender, switcher);

      expect(screen.getByText('evidence.txt')).toBeInTheDocument();
    });

    it('submits the kept Title, Body and attachment after the switch', async () => {
      const onSubmitProject = jest.fn().mockResolvedValue(undefined);
      const switcher = makeSwitcher();
      const { rerender } = render(
        <IssueCreateModalDialog
          {...makeProps({ projectSwitcher: switcher, onSubmitProject })}
        />,
      );
      fireEvent.change(screen.getByLabelText('Title'), {
        target: { value: 'Kept title' },
      });
      fireEvent.change(screen.getByLabelText('Body'), {
        target: { value: 'Kept body' },
      });
      const file = new File(['x'], 'kept.txt', { type: 'text/plain' });
      attachFile(file);
      const menu = openMenu();
      fireEvent.click(within(menu).getByRole('menuitem', { name: /^beta$/ }));
      rerender(
        <IssueCreateModalDialog
          {...makeProps({
            storyEntries: betaStories,
            agentOptions: betaAgents,
            onSubmitProject,
            projectSwitcher: { ...switcher, selectedPjcode: 'beta' },
          })}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Create' }));

      await screen.findByRole('button', { name: 'Create' });
      expect(onSubmitProject).toHaveBeenCalledWith({
        storyName: null,
        agentOptionId: null,
        title: 'Kept title',
        body: 'Kept body',
        files: [file],
      });
    });
  });

  describe('story and agent selection across a switch', () => {
    type Case = {
      name: string;
      story: string | null;
      agent: string | null;
      expectedStory: string | null;
      expectedAgent: string | null;
      expectedAgentId: string | null;
    };
    const cases: Case[] = [
      {
        name: 'keeps both when the new project has the same names',
        story: 'regular / ops',
        agent: 'developer',
        expectedStory: 'regular / ops',
        expectedAgent: 'developer',
        expectedAgentId: 'beta-agent-developer',
      },
      {
        name: 'clears both when the new project has neither name',
        story: 'regular / dev',
        agent: 'chore',
        expectedStory: null,
        expectedAgent: null,
        expectedAgentId: null,
      },
      {
        name: 'keeps the story and clears the agent',
        story: 'regular / ops',
        agent: 'chore',
        expectedStory: 'regular / ops',
        expectedAgent: null,
        expectedAgentId: null,
      },
      {
        name: 'clears the story and keeps the agent',
        story: 'regular / dev',
        agent: 'developer',
        expectedStory: null,
        expectedAgent: 'developer',
        expectedAgentId: 'beta-agent-developer',
      },
      {
        name: 'keeps an unselected story and agent unselected',
        story: null,
        agent: null,
        expectedStory: null,
        expectedAgent: null,
        expectedAgentId: null,
      },
    ];
    const phases = [
      { phase: 'while the options load', loadingFirst: true },
      { phase: 'when the options arrive at once', loadingFirst: false },
    ];

    describe.each(phases)('$phase', ({ loadingFirst }) => {
      it.each(cases)(
        '$name',
        async ({
          story,
          agent,
          expectedStory,
          expectedAgent,
          expectedAgentId,
        }) => {
          const onSubmitProject = jest.fn().mockResolvedValue(undefined);
          const switcher = makeSwitcher();
          const { rerender } = render(
            <IssueCreateModalDialog
              {...makeProps({ projectSwitcher: switcher, onSubmitProject })}
            />,
          );
          if (story !== null) {
            fireEvent.click(screen.getByRole('button', { name: story }));
          }
          if (agent !== null) {
            fireEvent.click(screen.getByRole('button', { name: agent }));
          }
          fireEvent.change(screen.getByLabelText('Title'), {
            target: { value: 'Switch task' },
          });

          const menu = openMenu();
          fireEvent.click(
            within(menu).getByRole('menuitem', { name: /^beta$/ }),
          );
          if (loadingFirst) {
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
          }
          rerender(
            <IssueCreateModalDialog
              {...makeProps({
                storyEntries: betaStories,
                agentOptions: betaAgents,
                onSubmitProject,
                projectSwitcher: { ...switcher, selectedPjcode: 'beta' },
              })}
            />,
          );

          expect(pressed('No story')).toBe(
            expectedStory === null ? 'true' : 'false',
          );
          if (expectedStory !== null) {
            expect(pressed(expectedStory)).toBe('true');
          }
          for (const entry of betaStories) {
            if (entry.storyName !== expectedStory) {
              expect(pressed(entry.storyName)).toBe('false');
            }
          }
          for (const option of betaAgents) {
            expect(pressed(option.name)).toBe(
              option.name === expectedAgent ? 'true' : 'false',
            );
          }

          fireEvent.click(screen.getByRole('button', { name: 'Create' }));
          await screen.findByRole('button', { name: 'Create' });
          expect(onSubmitProject).toHaveBeenCalledWith(
            expect.objectContaining({
              storyName: expectedStory,
              agentOptionId: expectedAgentId,
            }),
          );
        },
      );
    });
  });

  describe('loading and load error', () => {
    it('disables Create while the options are loading', () => {
      render(
        <IssueCreateModalDialog
          {...makeProps({
            projectSwitcher: makeSwitcher({
              selectedPjcode: 'beta',
              isLoadingOptions: true,
            }),
          })}
        />,
      );

      expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    });

    it('enables Create once loading has finished', () => {
      render(
        <IssueCreateModalDialog
          {...makeProps({
            projectSwitcher: makeSwitcher({ selectedPjcode: 'beta' }),
          })}
        />,
      );

      expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();
    });

    it('shows loadError in an alert and disables Create', () => {
      render(
        <IssueCreateModalDialog
          {...makeProps({
            projectSwitcher: makeSwitcher({
              selectedPjcode: 'beta',
              loadError: 'Could not load beta options',
            }),
          })}
        />,
      );

      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not load beta options',
      );
      expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    });

    it('does not submit when Create is clicked while loading', () => {
      const onSubmitProject = jest.fn().mockResolvedValue(undefined);
      render(
        <IssueCreateModalDialog
          {...makeProps({
            onSubmitProject,
            projectSwitcher: makeSwitcher({
              selectedPjcode: 'beta',
              isLoadingOptions: true,
            }),
          })}
        />,
      );
      fireEvent.change(screen.getByLabelText('Title'), {
        target: { value: 'Too early' },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Create' }));

      expect(onSubmitProject).not.toHaveBeenCalled();
    });

    it('shows no load-error alert when loadError is null', () => {
      render(<IssueCreateModalDialog {...makeProps()} />);

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });
});
