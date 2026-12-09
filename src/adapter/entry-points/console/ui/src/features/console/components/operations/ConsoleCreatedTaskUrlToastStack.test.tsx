import { fireEvent, render, within } from '@testing-library/react';
import { ConsoleCreatedTaskUrlToastStack } from './ConsoleCreatedTaskUrlToastStack';

describe('ConsoleCreatedTaskUrlToastStack', () => {
  it('renders two copy buttons in one group and copies each URL independently', () => {
    const writeText = jest.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const urls = [
      'https://github.com/acme/portal/issues/42',
      'https://github.com/acme/portal/issues/43',
    ];

    const view = render(
      <ConsoleCreatedTaskUrlToastStack urls={urls} onDismiss={() => {}} />,
    );

    const group = view.getByRole('group', { name: 'Created tasks' });
    const copyButtons = within(group).getAllByRole('button', {
      name: 'Copy URL',
    });
    expect(copyButtons).toHaveLength(2);

    fireEvent.click(copyButtons[0]);
    fireEvent.click(copyButtons[1]);

    expect(writeText).toHaveBeenNthCalledWith(1, urls[0]);
    expect(writeText).toHaveBeenNthCalledWith(2, urls[1]);
  });

  it('dismisses only the first URL when its toast is dismissed', () => {
    const onDismiss = jest.fn();
    const urls = [
      'https://github.com/acme/portal/issues/42',
      'https://github.com/acme/portal/issues/43',
    ];

    const view = render(
      <ConsoleCreatedTaskUrlToastStack urls={urls} onDismiss={onDismiss} />,
    );

    const group = view.getByRole('group', { name: 'Created tasks' });
    fireEvent.click(
      within(group).getAllByRole('button', {
        name: 'Dismiss created task',
      })[0],
    );

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith(urls[0]);
  });

  it('renders one Open link per toast, each pointing at its own URL', () => {
    const urls = [
      'https://github.com/acme/portal/issues/42',
      'https://github.com/acme/portal/issues/43',
    ];

    const view = render(
      <ConsoleCreatedTaskUrlToastStack urls={urls} onDismiss={() => {}} />,
    );

    const group = view.getByRole('group', { name: 'Created tasks' });
    const openLinks = within(group).getAllByRole('link', { name: 'Open' });
    expect(openLinks.map((link) => link.getAttribute('href'))).toEqual(urls);
    openLinks.forEach((link) => {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
    });
  });

  it('renders nothing when there are no URLs', () => {
    const { container } = render(
      <ConsoleCreatedTaskUrlToastStack urls={[]} onDismiss={() => {}} />,
    );

    expect(container.firstChild).toBeNull();
  });
});
