import { fireEvent, render, screen } from '@testing-library/react';
import { ConsoleProjectSettingsModalScreen } from './ConsoleProjectSettingsModalScreen';

const baseProps = {
  pjcodes: ['acme', 'beta'],
  inputValues: { acme: '5', beta: '3' },
  onChangeInput: jest.fn(),
  isLoading: false,
  isSaving: false,
  error: null,
  onSave: jest.fn(),
  onClose: jest.fn(),
  showExecutiveSummaryAndActionButtonOnAwaitingOwnerList: true,
  onChangeShowExecutiveSummaryAndActionButtonOnAwaitingOwnerList: jest.fn(),
  commentOldestCount: 2,
  commentLatestCount: 2,
  onChangeCommentOldestCount: jest.fn(),
  onChangeCommentLatestCount: jest.fn(),
};

describe('ConsoleProjectSettingsModalScreen', () => {
  it('shows all projects with their current max values', () => {
    render(<ConsoleProjectSettingsModalScreen {...baseProps} />);
    const acmeInput = screen.getByLabelText(
      'Maximum preparing issues count for acme',
    );
    const betaInput = screen.getByLabelText(
      'Maximum preparing issues count for beta',
    );
    expect((acmeInput as HTMLInputElement).value).toBe('5');
    expect((betaInput as HTMLInputElement).value).toBe('3');
  });

  it('shows an empty input when no value is set for a project', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        inputValues={{ acme: '', beta: '' }}
      />,
    );
    const acmeInput = screen.getByLabelText(
      'Maximum preparing issues count for acme',
    );
    expect((acmeInput as HTMLInputElement).value).toBe('');
  });

  it('calls onChangeInput with the pjcode and new string value when the user types', () => {
    const onChangeInput = jest.fn();
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        onChangeInput={onChangeInput}
      />,
    );
    const acmeInput = screen.getByLabelText(
      'Maximum preparing issues count for acme',
    );
    fireEvent.change(acmeInput, { target: { value: '10' } });
    expect(onChangeInput).toHaveBeenCalledWith('acme', '10');
  });

  it('calls onSave when Save is clicked', () => {
    const onSave = jest.fn();
    render(
      <ConsoleProjectSettingsModalScreen {...baseProps} onSave={onSave} />,
    );
    fireEvent.click(screen.getByLabelText('Save max settings'));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('keeps Save enabled when all project values are empty, so the comment counts can still be saved', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        inputValues={{ acme: '', beta: '' }}
      />,
    );
    expect(screen.getByLabelText('Save max settings')).toBeEnabled();
  });

  it.each([{ value: '1e3' }, { value: '1.5' }, { value: '-1' }])(
    'disables Save when a project value is $value, which is not a plain integer from 0 to 999',
    ({ value }) => {
      render(
        <ConsoleProjectSettingsModalScreen
          {...baseProps}
          inputValues={{ acme: value, beta: '3' }}
        />,
      );
      expect(screen.getByLabelText('Save max settings')).toBeDisabled();
    },
  );

  it('keeps Save enabled when no project is listed, so the comment counts can still be saved', () => {
    render(<ConsoleProjectSettingsModalScreen {...baseProps} pjcodes={[]} />);
    expect(screen.getByLabelText('Save max settings')).toBeEnabled();
  });

  it('disables Save when a project value is negative even if another project is valid', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        inputValues={{ acme: '-1', beta: '3' }}
      />,
    );
    expect(screen.getByLabelText('Save max settings')).toBeDisabled();
  });

  it('enables Save when at least one project has a valid value', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        inputValues={{ acme: '5', beta: '' }}
      />,
    );
    expect(screen.getByLabelText('Save max settings')).not.toBeDisabled();
  });

  it('enables Save when a project has value 0 (to disable auto-preparation)', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        inputValues={{ acme: '0', beta: '' }}
      />,
    );
    expect(screen.getByLabelText('Save max settings')).not.toBeDisabled();
  });

  it('disables Save when isSaving is true', () => {
    render(
      <ConsoleProjectSettingsModalScreen {...baseProps} isSaving={true} />,
    );
    expect(screen.getByLabelText('Save max settings')).toBeDisabled();
  });

  it('shows a loading state when isLoading is true', () => {
    render(
      <ConsoleProjectSettingsModalScreen {...baseProps} isLoading={true} />,
    );
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(
      screen.queryByLabelText('Maximum preparing issues count for acme'),
    ).toBeNull();
  });

  it('shows an error message when error is set', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        error="Something went wrong"
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
  });

  it('calls onClose when the close button is clicked', () => {
    const onClose = jest.fn();
    render(
      <ConsoleProjectSettingsModalScreen {...baseProps} onClose={onClose} />,
    );
    fireEvent.click(screen.getByLabelText('Close max settings'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows updated input value on rerender', () => {
    const { rerender } = render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        inputValues={{ acme: '3', beta: '3' }}
      />,
    );
    let acmeInput = screen.getByLabelText(
      'Maximum preparing issues count for acme',
    );
    expect((acmeInput as HTMLInputElement).value).toBe('3');
    rerender(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        inputValues={{ acme: '9', beta: '3' }}
      />,
    );
    acmeInput = screen.getByLabelText(
      'Maximum preparing issues count for acme',
    );
    expect((acmeInput as HTMLInputElement).value).toBe('9');
  });

  it('labels the dialog as Max settings', () => {
    render(<ConsoleProjectSettingsModalScreen {...baseProps} />);
    expect(screen.getByRole('dialog')).toHaveAttribute(
      'aria-label',
      'Max settings',
    );
  });

  it('renders a create task link when nameWithOwnerByPjcode is provided', () => {
    const { getByRole } = render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        nameWithOwnerByPjcode={{
          acme: 'HiromiShikata/umino-corporait-operation',
        }}
      />,
    );
    const link = getByRole('link', { name: 'Create task in acme' });
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute(
      'href',
      'https://github.com/HiromiShikata/umino-corporait-operation/issues/new',
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });

  it('renders no create task link when nameWithOwnerByPjcode is null', () => {
    const { queryByRole } = render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        nameWithOwnerByPjcode={null}
      />,
    );
    expect(queryByRole('link', { name: 'Create task in acme' })).toBeNull();
  });

  it('renders no create task link for a pjcode absent from nameWithOwnerByPjcode', () => {
    const { getByRole, queryByRole } = render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        nameWithOwnerByPjcode={{
          acme: 'HiromiShikata/umino-corporait-operation',
        }}
      />,
    );
    expect(queryByRole('link', { name: 'Create task in beta' })).toBeNull();
    expect(
      getByRole('link', { name: 'Create task in acme' }),
    ).toBeInTheDocument();
  });

  it('has max attribute set to 999 to signal the 3-digit constraint', () => {
    render(<ConsoleProjectSettingsModalScreen {...baseProps} />);
    const acmeInput = screen.getByLabelText(
      'Maximum preparing issues count for acme',
    );
    expect((acmeInput as HTMLInputElement).max).toBe('999');
  });

  it('disables Save when a value exceeds 999', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        inputValues={{ acme: '1000', beta: '' }}
      />,
    );
    expect(screen.getByLabelText('Save max settings')).toBeDisabled();
  });

  it('renders the awaiting owner list visibility switch with its accessible name when not loading', () => {
    render(<ConsoleProjectSettingsModalScreen {...baseProps} />);
    expect(
      screen.getByRole('switch', {
        name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
      }),
    ).toBeInTheDocument();
  });

  it('does not render the awaiting owner list visibility switch while isLoading is true', () => {
    render(
      <ConsoleProjectSettingsModalScreen {...baseProps} isLoading={true} />,
    );
    expect(
      screen.queryByRole('switch', {
        name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
      }),
    ).toBeNull();
  });

  it('reflects showExecutiveSummaryAndActionButtonOnAwaitingOwnerList true as aria-checked true', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        showExecutiveSummaryAndActionButtonOnAwaitingOwnerList={true}
      />,
    );
    expect(
      screen.getByRole('switch', {
        name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
      }),
    ).toHaveAttribute('aria-checked', 'true');
  });

  it('reflects showExecutiveSummaryAndActionButtonOnAwaitingOwnerList false as aria-checked false', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        showExecutiveSummaryAndActionButtonOnAwaitingOwnerList={false}
      />,
    );
    expect(
      screen.getByRole('switch', {
        name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
      }),
    ).toHaveAttribute('aria-checked', 'false');
  });

  it('calls onChangeShowExecutiveSummaryAndActionButtonOnAwaitingOwnerList with the flipped boolean when clicked', () => {
    const onChange = jest.fn();
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        showExecutiveSummaryAndActionButtonOnAwaitingOwnerList={true}
        onChangeShowExecutiveSummaryAndActionButtonOnAwaitingOwnerList={
          onChange
        }
      />,
    );
    fireEvent.click(
      screen.getByRole('switch', {
        name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
      }),
    );
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('disables the awaiting owner list visibility switch when isSaving is true', () => {
    render(
      <ConsoleProjectSettingsModalScreen {...baseProps} isSaving={true} />,
    );
    expect(
      screen.getByRole('switch', {
        name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
      }),
    ).toBeDisabled();
  });
});

describe('ConsoleProjectSettingsModalScreen comment fold inputs', () => {
  it('shows the saved Oldest and Latest counts under the Comments heading', () => {
    render(
      <ConsoleProjectSettingsModalScreen
        {...baseProps}
        commentOldestCount={3}
        commentLatestCount={4}
      />,
    );
    expect(screen.getByText('Comments')).toBeInTheDocument();
    expect((screen.getByLabelText('Oldest') as HTMLInputElement).value).toBe(
      '3',
    );
    expect((screen.getByLabelText('Latest') as HTMLInputElement).value).toBe(
      '4',
    );
  });

  it.each([
    {
      label: 'Oldest',
      input: '5',
      expected: 5,
      handler: 'onChangeCommentOldestCount',
    },
    {
      label: 'Oldest',
      input: '-1',
      expected: 0,
      handler: 'onChangeCommentOldestCount',
    },
    {
      label: 'Oldest',
      input: '',
      expected: 0,
      handler: 'onChangeCommentOldestCount',
    },
    {
      label: 'Latest',
      input: '0',
      expected: 0,
      handler: 'onChangeCommentLatestCount',
    },
    {
      label: 'Latest',
      input: '7',
      expected: 7,
      handler: 'onChangeCommentLatestCount',
    },
  ])(
    'reports $label=$input as $expected through $handler',
    ({ label, input, expected, handler }) => {
      const onChange = jest.fn();
      render(
        <ConsoleProjectSettingsModalScreen
          {...baseProps}
          onChangeCommentOldestCount={
            handler === 'onChangeCommentOldestCount' ? onChange : jest.fn()
          }
          onChangeCommentLatestCount={
            handler === 'onChangeCommentLatestCount' ? onChange : jest.fn()
          }
        />,
      );
      fireEvent.change(screen.getByLabelText(label), {
        target: { value: input },
      });
      expect(onChange).toHaveBeenCalledWith(expected);
    },
  );

  it('disables the comment inputs while saving', () => {
    render(
      <ConsoleProjectSettingsModalScreen {...baseProps} isSaving={true} />,
    );
    expect(screen.getByLabelText('Oldest')).toBeDisabled();
    expect(screen.getByLabelText('Latest')).toBeDisabled();
  });

  it('does not render the comment fold inputs while isLoading is true', () => {
    render(
      <ConsoleProjectSettingsModalScreen {...baseProps} isLoading={true} />,
    );
    expect(screen.queryByLabelText('Oldest')).toBeNull();
    expect(screen.queryByLabelText('Latest')).toBeNull();
  });
});
