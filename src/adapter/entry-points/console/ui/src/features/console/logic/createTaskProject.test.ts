import {
  type ConsoleCreateTaskDialogOptions,
  type ConsoleCreateTaskDialogSnapshot,
  resolveCreateTaskDialogOptions,
} from './createTaskProject';

const displayed: ConsoleCreateTaskDialogOptions = {
  storyEntries: [],
  agentOptions: [{ id: 'displayed-agent', name: 'developer', color: 'BLUE' }],
};

const snapshot: ConsoleCreateTaskDialogSnapshot = {
  pjcode: 'globex',
  nameWithOwner: 'globex-org/globex-repo',
  storyEntries: [],
  agentOptions: [{ id: 'snapshot-agent', name: 'reviewer', color: 'GRAY' }],
};

describe('resolveCreateTaskDialogOptions', () => {
  it.each([
    {
      name: 'no snapshot resolves to the displayed options',
      snapshot: null,
      isDisplayedProject: (_pjcode: string) => false,
      expected: displayed,
    },
    {
      name: 'a snapshot of the displayed project resolves to the displayed options',
      snapshot,
      isDisplayedProject: (pjcode: string) => pjcode === 'globex',
      expected: displayed,
    },
    {
      name: 'a snapshot of another project resolves to the snapshot options',
      snapshot,
      isDisplayedProject: (pjcode: string) => pjcode === 'acme',
      expected: snapshot,
    },
  ])('$name', ({ snapshot: input, isDisplayedProject, expected }) => {
    const resolved = resolveCreateTaskDialogOptions(
      input,
      displayed,
      isDisplayedProject,
    );
    expect(resolved.agentOptions).toEqual(expected.agentOptions);
    expect(resolved.storyEntries).toEqual(expected.storyEntries);
  });
});
