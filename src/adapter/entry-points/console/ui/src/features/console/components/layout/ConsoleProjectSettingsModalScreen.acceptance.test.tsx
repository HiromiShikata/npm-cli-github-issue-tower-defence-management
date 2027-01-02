import { fireEvent, render, screen } from '@testing-library/react';
import { ConsoleProjectSettingsModalScreen } from './ConsoleProjectSettingsModalScreen';

const props = {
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

describe('ConsoleProjectSettingsModalScreen acceptance', () => {
  it('uses Settings as the dialog title and accessible name', () => {
    render(<ConsoleProjectSettingsModalScreen {...props} />);

    expect(screen.getByRole('dialog')).toHaveAttribute(
      'aria-label',
      'Settings',
    );
    expect(
      screen.getByRole('heading', { name: 'Settings' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('dialog', { name: 'Settings' }),
    ).toBeInTheDocument();
  });

  it('names the per-project limit group and keeps the Comments controls layout', () => {
    render(<ConsoleProjectSettingsModalScreen {...props} />);

    expect(
      screen.getByRole('heading', {
        name: 'Maximum preparing issues count',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Comments')).toBeInTheDocument();
    expect(screen.getByLabelText('Oldest')).toHaveValue(2);
    expect(screen.getByLabelText('Latest')).toHaveValue(2);
  });

  it('preserves the Save callback when a reachable server value is changed', () => {
    const onSave = jest.fn();
    const onChangeInput = jest.fn();
    render(
      <ConsoleProjectSettingsModalScreen
        {...props}
        onSave={onSave}
        onChangeInput={onChangeInput}
      />,
    );

    fireEvent.change(
      screen.getByLabelText('Maximum preparing issues count for acme'),
      {
        target: { value: '7' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(onChangeInput).toHaveBeenCalledWith('acme', '7');
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
