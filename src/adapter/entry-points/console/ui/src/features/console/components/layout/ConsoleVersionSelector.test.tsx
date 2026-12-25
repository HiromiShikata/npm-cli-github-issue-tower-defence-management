import { fireEvent, render, screen } from '@testing-library/react';
import { ConsoleVersionSelector } from './ConsoleVersionSelector';

describe('ConsoleVersionSelector', () => {
  test.each([
    ['v1', 'V1'],
    ['v2', 'V2'],
  ] as const)('shows %s as selected', (selectedVersion, expectedLabel) => {
    render(
      <ConsoleVersionSelector
        selectedVersion={selectedVersion}
        onSelectVersion={jest.fn()}
      />,
    );

    expect(screen.getByRole('option', { name: expectedLabel })).toBeSelected();
  });

  it('reports a V2 selection', () => {
    const onSelectVersion = jest.fn();
    render(
      <ConsoleVersionSelector
        selectedVersion="v1"
        onSelectVersion={onSelectVersion}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Console version' }), {
      target: { value: 'v2' },
    });

    expect(onSelectVersion).toHaveBeenCalledWith('v2');
  });
});
