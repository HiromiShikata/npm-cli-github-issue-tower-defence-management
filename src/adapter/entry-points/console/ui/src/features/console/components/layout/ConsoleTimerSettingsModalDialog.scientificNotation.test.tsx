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
  it('interprets the complete scientific-notation value as minutes', () => {
    const onChangeMinutes = jest.fn();
    const { getByLabelText } = render(
      <ConsoleTimerSettingsModalDialog
        {...props}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.change(getByLabelText('alpha'), { target: { value: '1e2' } });
    expect(onChangeMinutes).toHaveBeenCalledWith('alpha', 100);
  });

  it('keeps integer values above 999', () => {
    const onChangeMinutes = jest.fn();
    const { getByLabelText } = render(
      <ConsoleTimerSettingsModalDialog
        {...props}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.change(getByLabelText('alpha'), { target: { value: '1000' } });
    expect(onChangeMinutes).toHaveBeenCalledWith('alpha', 1000);
  });
});
