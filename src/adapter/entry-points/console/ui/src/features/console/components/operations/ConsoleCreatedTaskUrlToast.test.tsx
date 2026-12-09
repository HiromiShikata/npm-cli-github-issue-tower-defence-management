import { fireEvent, render, within } from '@testing-library/react';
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
    fireEvent.click(view.getByRole('button', { name: 'Dismiss created task' }));

    expect(writeText).toHaveBeenCalledWith(url);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('offers an Open link to the exact URL that opens in a new tab', () => {
    const url = 'https://github.com/acme/portal/issues/42';

    const view = render(
      <ConsoleCreatedTaskUrlToast url={url} onDismiss={() => {}} />,
    );

    const group = view.getByRole('group', { name: 'Task created' });
    const openLink = within(group).getByRole('link', { name: 'Open' });
    expect(openLink.getAttribute('href')).toBe(url);
    expect(openLink.getAttribute('target')).toBe('_blank');
    expect(openLink.getAttribute('rel')).toContain('noopener');
    expect(openLink.getAttribute('rel')).toContain('noreferrer');
  });

  it('keeps Copy URL and Dismiss working and does not dismiss when Open is clicked', () => {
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

    const openLink = view.getByRole('link', { name: 'Open' });
    openLink.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(openLink);
    expect(onDismiss).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole('button', { name: 'Copy URL' }));
    expect(writeText).toHaveBeenCalledWith(url);
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Dismiss created task' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
