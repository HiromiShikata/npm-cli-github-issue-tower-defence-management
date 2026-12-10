import { fireEvent, render } from '@testing-library/react';
import { ConsoleRareActions } from './ConsoleRareActions';

describe('ConsoleRareActions', () => {
  it('renders the reactivation trigger button with its visible ellipsis', () => {
    const { getByRole } = render(
      <ConsoleRareActions onOpenReactivationTrigger={jest.fn()} />,
    );
    expect(
      getByRole('button', { name: 'Reactivation Trigger' }),
    ).toHaveTextContent('⋯');
  });

  it('opens the reactivation trigger when the button is clicked', () => {
    const onOpenReactivationTrigger = jest.fn();
    const { getByRole } = render(
      <ConsoleRareActions
        onOpenReactivationTrigger={onOpenReactivationTrigger}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Reactivation Trigger' }));
    expect(onOpenReactivationTrigger).toHaveBeenCalledTimes(1);
  });

  it('disables the reactivation trigger when no opener is available', () => {
    const { getByRole } = render(
      <ConsoleRareActions onOpenReactivationTrigger={null} />,
    );
    const button = getByRole('button', { name: 'Reactivation Trigger' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
  });

  it('does not render the removed inline depended issue controls after opening', () => {
    const { getByRole, queryByRole, queryByLabelText } = render(
      <ConsoleRareActions onOpenReactivationTrigger={jest.fn()} />,
    );
    fireEvent.click(getByRole('button', { name: 'Reactivation Trigger' }));
    expect(queryByLabelText('Depended Issue URL')).toBeNull();
    expect(queryByRole('button', { name: 'Set Depended Issue' })).toBeNull();
  });
});
