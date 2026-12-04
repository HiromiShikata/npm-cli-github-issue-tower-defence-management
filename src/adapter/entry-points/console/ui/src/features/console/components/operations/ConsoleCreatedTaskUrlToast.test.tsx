import { fireEvent, render } from '@testing-library/react';
import { ConsoleCreatedTaskUrlToast } from './ConsoleCreatedTaskUrlToast';

describe('ConsoleCreatedTaskUrlToast', () => {
  it('shows the created-task label, copies the exact URL, and dismisses', () => {
    const writeText = jest.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onDismiss = jest.fn();
    const url = 'https://github.com/acme/portal/issues/42';

    const view = render(
      <ConsoleCreatedTaskUrlToast url={url} onDismiss={onDismiss} />,
    );

    expect(view.getByRole('group', { name: 'Task created' })).toHaveTextContent(
      'Task created',
    );
    fireEvent.click(view.getByRole('button', { name: 'Copy URL' }));
    fireEvent.click(
      view.getByRole('button', { name: 'Dismiss created task' }),
    );

    expect(writeText).toHaveBeenCalledWith(url);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
