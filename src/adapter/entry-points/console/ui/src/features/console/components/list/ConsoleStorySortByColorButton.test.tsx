import { fireEvent, render } from '@testing-library/react';
import { ConsoleStorySortByColorButton } from './ConsoleStorySortByColorButton';

describe('ConsoleStorySortByColorButton', () => {
  it('renders the sort button and calls its handler', () => {
    const onSortByColor = jest.fn();
    const { getByRole } = render(
      <ConsoleStorySortByColorButton
        inProgress={false}
        error={null}
        onSortByColor={onSortByColor}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Sort by color' }));
    expect(onSortByColor).toHaveBeenCalledTimes(1);
  });

  it('disables the button while in progress', () => {
    const { getByRole } = render(
      <ConsoleStorySortByColorButton
        inProgress
        error={null}
        onSortByColor={() => undefined}
      />,
    );
    expect(getByRole('button', { name: 'Sort by color' })).toBeDisabled();
  });

  it.each([
    { error: 'Sorting failed', visible: true },
    { error: null, visible: false },
  ])('renders error visibility correctly', ({ error, visible }) => {
    const { queryByRole } = render(
      <ConsoleStorySortByColorButton
        inProgress={false}
        error={error}
        onSortByColor={() => undefined}
      />,
    );
    const alert = queryByRole('alert');
    if (visible) {
      expect(alert).toHaveTextContent(error ?? '');
    } else {
      expect(alert).toBeNull();
    }
  });
});
