import { fireEvent, render } from '@testing-library/react';
import { ConsoleStorySearchInput } from './ConsoleStorySearchInput';

describe('ConsoleStorySearchInput', () => {
  it('renders the accessible search input with its controlled value', () => {
    const { getByTestId } = render(
      <ConsoleStorySearchInput value="Road" onChange={() => undefined} />,
    );
    const input = getByTestId('console-story-search-input');
    expect(input).toHaveAttribute('type', 'search');
    expect(input).toHaveAttribute('aria-label', 'ストーリーとタスクを検索');
    expect(input).toHaveValue('Road');
  });

  it('passes the full changed string to onChange on every typed change', () => {
    const onChange = jest.fn();
    const { getByTestId } = render(
      <ConsoleStorySearchInput value="" onChange={onChange} />,
    );
    fireEvent.change(getByTestId('console-story-search-input'), {
      target: { value: '日本 語' },
    });
    expect(onChange).toHaveBeenCalledWith('日本 語');
  });

  it('shows a clear button only for a non-empty value and clears it', () => {
    const onChange = jest.fn();
    const { getByTestId, queryByTestId, rerender } = render(
      <ConsoleStorySearchInput value="Road" onChange={onChange} />,
    );
    fireEvent.click(getByTestId('console-story-search-clear'));
    expect(onChange).toHaveBeenCalledWith('');
    rerender(<ConsoleStorySearchInput value="" onChange={onChange} />);
    expect(queryByTestId('console-story-search-clear')).not.toBeInTheDocument();
  });
});
