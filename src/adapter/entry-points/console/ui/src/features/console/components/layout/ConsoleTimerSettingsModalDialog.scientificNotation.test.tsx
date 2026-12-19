import { fireEvent, render } from '@testing-library/react';
import { ConsoleTimerSettingsModalDialog } from './ConsoleTimerSettingsModalDialog';

const props = {
  isOpen: true,
  isTimerActive: false,
  timerMode: false,
  projectMinutes: {},
  pjcodes: ['alpha'],
  isLoadingPjcodes: false,
  onOpen: jest.fn(),
  onToggleTimerMode: jest.fn(),
  onChangeMinutes: jest.fn(),
  onSave: jest.fn(),
  onClose: jest.fn(),
};

describe('ConsoleTimerSettingsModalDialog numeric input', () => {
  it.each([
    ['1e2', 100],
    ['1000', 1000],
    ['1.5', 1],
    ['2.9', 2],
    ['-3', 0],
    ['', 0],
    ['NaN', 0],
    ['not-a-number', 0],
  ])('converts %s to %d minutes', (value, expectedMinutes) => {
    const onChangeMinutes = jest.fn();
    const { getByLabelText } = render(
      <ConsoleTimerSettingsModalDialog
        {...props}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.change(getByLabelText('alpha'), { target: { value } });
    expect(onChangeMinutes).toHaveBeenCalledWith('alpha', expectedMinutes);
  });
});
