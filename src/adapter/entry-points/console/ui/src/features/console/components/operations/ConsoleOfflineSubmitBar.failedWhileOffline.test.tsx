import { fireEvent, render } from '@testing-library/react';
import { ConsoleOfflineSubmitBar } from './ConsoleOfflineSubmitBar';

describe('ConsoleOfflineSubmitBar failed actions while offline', () => {
  it('shows the failed operation and discard action while offline', () => {
    const onDiscard = jest.fn();
    const { getByRole, getByText } = render(
      <ConsoleOfflineSubmitBar
        isOnline={false}
        dataGeneratedAt={null}
        nextCheckAt={null}
        queued={[]}
        failed={[{ id: 'failed-1', label: 'Comment', reason: 'network' }]}
        flush={null}
        onRetry={jest.fn()}
        onRetryAll={jest.fn()}
        onDiscard={onDiscard}
      />,
    );
    fireEvent.click(getByRole('button', { name: /not sent/i }));
    expect(getByText('Comment')).toBeInTheDocument();
    fireEvent.click(getByRole('button', { name: 'Discard Comment' }));
    expect(onDiscard).toHaveBeenCalledWith('failed-1');
  });
});
