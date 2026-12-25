import { fireEvent, render, screen } from '@testing-library/react';
import { ConsoleVersionSelector } from './ConsoleVersionSelector';

describe('ConsoleVersionSelector', () => {
  test.each([
    'v1',
    'v2',
  ] as const)('shows %s as selected', (selectedVersion) => {
    render(
      <ConsoleVersionSelector
        selectedVersion={selectedVersion}
        onSelectVersion={jest.fn()}
      />,
    );

    const select = screen.getByRole('combobox', { name: 'Console version' });
    expect((select as HTMLSelectElement).value).toBe(selectedVersion);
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
