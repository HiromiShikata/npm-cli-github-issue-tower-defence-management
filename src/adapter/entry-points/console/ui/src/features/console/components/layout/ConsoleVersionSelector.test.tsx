import { fireEvent, render, screen } from '@testing-library/react';
import { ConsoleVersionSelector } from './ConsoleVersionSelector';

describe('ConsoleVersionSelector', () => {
  test.each([
    ['v1', 'V1'],
    ['v2', 'V2'],
  ] as const)('shows %s as selected', (selectedVersion, visibleText) => {
    render(
      <ConsoleVersionSelector
        selectedVersion={selectedVersion}
        onSelectVersion={jest.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Console version' }),
    ).toHaveTextContent(visibleText);
  });

  it('opens a menu and selects V2', () => {
    const onSelectVersion = jest.fn();
    render(
      <ConsoleVersionSelector
        selectedVersion="v1"
        onSelectVersion={onSelectVersion}
      />,
    );

    expect(screen.queryByRole('menu', { name: 'Console version' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Console version' }));
    expect(
      screen.getByRole('menu', { name: 'Console version' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'V1' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    fireEvent.click(screen.getByRole('menuitemradio', { name: 'V2' }));

    expect(onSelectVersion).toHaveBeenCalledWith('v2');
    expect(onSelectVersion).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: 'Console version' })).toBeNull();
  });

  it('does not render a native selector', () => {
    render(
      <ConsoleVersionSelector
        selectedVersion="v1"
        onSelectVersion={jest.fn()}
      />,
    );

    expect(screen.queryByRole('option')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
