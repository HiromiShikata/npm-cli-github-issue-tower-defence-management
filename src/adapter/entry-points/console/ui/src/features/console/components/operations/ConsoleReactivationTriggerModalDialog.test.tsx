import { fireEvent, render } from '@testing-library/react';
import type { ReactivationTriggerValue } from '../../logic/consoleReactivationTrigger';
import { ConsoleReactivationTriggerModalDialog } from './ConsoleReactivationTriggerModalDialog';

const current: ReactivationTriggerValue = {
  dependedIssueUrls: [
    'https://github.com/owner/repo/issues/1',
    'https://github.com/owner/repo/issues/2',
  ],
  nextActionDate: '2026-12-14',
  nextActionHour: 1,
};

describe('ConsoleReactivationTriggerModalDialog', () => {
  it('renders nothing while closed', () => {
    const { container } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen={false}
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the accessible modal and pre-fills all current values', () => {
    const { getByRole, getByLabelText } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    expect(
      getByRole('dialog', { name: 'Reactivation Trigger' }),
    ).toHaveAttribute('aria-modal', 'true');
    expect(getByLabelText('Depended Issue URL')).toHaveValue(
      'https://github.com/owner/repo/issues/1,https://github.com/owner/repo/issues/2',
    );
    expect(getByLabelText('Next Action Date')).toHaveValue('2026-12-14');
    expect(getByLabelText('Next Action Hour (UTC)')).toHaveValue('1');
  });

  it('renders Cancel and Save with the console operation button class', () => {
    const { getByRole } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    const buttonCases = [
      { name: 'Cancel', className: 'console-op-button' },
      { name: 'Save', className: 'console-op-button' },
    ];

    for (const buttonCase of buttonCases) {
      expect(getByRole('button', { name: buttonCase.name })).toHaveClass(
        buttonCase.className,
      );
    }
  });

  it('renders both clear buttons with the reactivation trigger clear class', () => {
    const { getByRole } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    const buttonCases = [
      {
        name: 'Clear next action date',
        className: 'console-reactivation-trigger-clear',
      },
      {
        name: 'Clear next action hour',
        className: 'console-reactivation-trigger-clear',
      },
    ];

    for (const buttonCase of buttonCases) {
      expect(getByRole('button', { name: buttonCase.name })).toHaveClass(
        buttonCase.className,
      );
    }
  });

  it('renders the title with the bold timer settings title class', () => {
    const { getByRole } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );

    expect(
      getByRole('heading', { name: 'Reactivation Trigger', level: 2 }),
    ).toHaveClass(
      'console-timer-settings-title',
      'console-reactivation-trigger-title',
    );
  });

  it('keeps the console operation button class on a disabled Save', () => {
    const { getByRole } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    const saveButton = getByRole('button', { name: 'Save' });

    expect(saveButton).toBeDisabled();
    expect(saveButton).toHaveClass('console-op-button');
  });

  it('renders a placeholder and every UTC hour option', () => {
    const { getByRole } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={{
          dependedIssueUrls: [],
          nextActionDate: null,
          nextActionHour: null,
        }}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    const options = getByRole('combobox').querySelectorAll('option');
    expect(options).toHaveLength(25);
    expect(options[0]).toHaveValue('');
    expect(options[1]).toHaveValue('0');
    expect(options[1]).toHaveTextContent('00:00');
    expect(options[10]).toHaveValue('9');
    expect(options[10]).toHaveTextContent('09:00');
    expect(options[24]).toHaveValue('23');
    expect(options[24]).toHaveTextContent('23:00');
  });

  it('keeps Save disabled until a draft value changes', () => {
    const { getByRole, getByLabelText } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    const saveButton = getByRole('button', { name: 'Save' });
    expect(saveButton).toBeDisabled();
    fireEvent.change(getByLabelText('Next Action Date'), {
      target: { value: '2026-12-15' },
    });
    expect(saveButton).not.toBeDisabled();
  });

  it('saves parsed textarea edits and selected schedule values', () => {
    const onSave = jest.fn();
    const { getByRole, getByLabelText } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={{
          dependedIssueUrls: [],
          nextActionDate: null,
          nextActionHour: null,
        }}
        onSave={onSave}
        onCancel={jest.fn()}
      />,
    );
    fireEvent.change(getByLabelText('Depended Issue URL'), {
      target: { value: ' first, second ' },
    });
    fireEvent.change(getByLabelText('Next Action Date'), {
      target: { value: '2026-12-14' },
    });
    fireEvent.change(getByLabelText('Next Action Hour (UTC)'), {
      target: { value: '1' },
    });
    fireEvent.click(getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith({
      dependedIssueUrls: ['first', 'second'],
      nextActionDate: '2026-12-14',
      nextActionHour: 1,
    });
  });

  it('clears date and hour as null in the saved draft', () => {
    const onSave = jest.fn();
    const { getByRole, getByLabelText } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={onSave}
        onCancel={jest.fn()}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Clear next action date' }));
    fireEvent.click(getByRole('button', { name: 'Clear next action hour' }));
    fireEvent.click(getByRole('button', { name: 'Save' }));
    expect(getByLabelText('Next Action Date')).toHaveValue('');
    expect(getByLabelText('Next Action Hour (UTC)')).toHaveValue('');
    expect(onSave).toHaveBeenCalledWith({
      dependedIssueUrls: current.dependedIssueUrls,
      nextActionDate: null,
      nextActionHour: null,
    });
  });

  it('cancels without saving and ignores overlay clicks', () => {
    const onCancel = jest.fn();
    const onSave = jest.fn();
    const { getByRole, getByTestId } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={onSave}
        onCancel={onCancel}
      />,
    );
    fireEvent.click(getByTestId('reactivation-trigger-overlay'));
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('resets its draft when reopened', () => {
    const { getByLabelText, rerender } = render(
      <ConsoleReactivationTriggerModalDialog
        isOpen={false}
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    rerender(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    fireEvent.change(getByLabelText('Depended Issue URL'), {
      target: { value: 'unsaved' },
    });
    rerender(
      <ConsoleReactivationTriggerModalDialog
        isOpen={false}
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    rerender(
      <ConsoleReactivationTriggerModalDialog
        isOpen
        current={current}
        onSave={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    expect(getByLabelText('Depended Issue URL')).toHaveValue(
      'https://github.com/owner/repo/issues/1,https://github.com/owner/repo/issues/2',
    );
  });
});
