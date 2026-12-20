import { fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleColor } from '../../logic/types';
import { ConsoleStoryCreateModalDialog } from './ConsoleStoryCreateModalDialog';

const defaultProps = {
  onSubmit: (_storyName: string, _color: ConsoleColor) => Promise.resolve(),
  onClose: () => undefined,
};

describe('ConsoleStoryCreateModalDialog', () => {
  it('renders the Add story dialog', () => {
    const { getByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} />,
    );
    expect(getByRole('dialog', { name: 'Add story' })).toBeInTheDocument();
  });

  it('renders an input with placeholder Story name', () => {
    const { getByPlaceholderText } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} />,
    );
    expect(getByPlaceholderText('Story name')).toBeInTheDocument();
  });

  it('calls onSubmit with the story name when Create is clicked', async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    const { getByPlaceholderText, getByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} onSubmit={onSubmit} />,
    );
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: 'My new story' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('My new story', 'RED'),
    );
  });

  it('renders the color swatches in sort order with RED selected', () => {
    const { getAllByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} />,
    );
    const swatches = getAllByRole('button').filter(
      (button) => button.getAttribute('aria-pressed') !== null,
    );
    expect(swatches.map((button) => button.getAttribute('aria-label'))).toEqual(
      ['RED', 'YELLOW', 'BLUE', 'GREEN', 'ORANGE', 'PINK', 'PURPLE', 'GRAY'],
    );
    expect(
      swatches.map((button) => button.getAttribute('aria-pressed')),
    ).toEqual([
      'true',
      'false',
      'false',
      'false',
      'false',
      'false',
      'false',
      'false',
    ]);
  });

  it('renders the Color label before the first swatch button', () => {
    const { getByText, getAllByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} />,
    );
    const colorLabel = getByText('Color');
    const firstSwatch = getAllByRole('button').filter(
      (button) => button.getAttribute('aria-pressed') !== null,
    )[0];

    expect(
      colorLabel.compareDocumentPosition(firstSwatch) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ['RED', ''],
    ['YELLOW', ''],
    ['BLUE', ''],
    ['GREEN', ''],
    ['ORANGE', ''],
    ['PINK', ''],
    ['PURPLE', ''],
    ['GRAY', 'disable'],
  ])('renders %s swatch with the expected text', (color, expectedText) => {
    const { getByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} />,
    );

    expect(getByRole('button', { name: color }).textContent).toBe(expectedText);
  });

  it('keeps exactly one selected swatch across RED and BLUE clicks', () => {
    const { getAllByRole, getByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} />,
    );
    const selectedColorAfterEachClick = [
      { color: 'RED', expectedSelectedColor: 'RED' },
      { color: 'BLUE', expectedSelectedColor: 'BLUE' },
    ].map(({ color, expectedSelectedColor }) => {
      fireEvent.click(getByRole('button', { name: color }));
      const selectedSwatches = getAllByRole('button').filter(
        (button) => button.getAttribute('aria-pressed') === 'true',
      );
      expect(selectedSwatches).toHaveLength(1);
      expect(selectedSwatches[0]).toHaveAccessibleName(expectedSelectedColor);
      return selectedSwatches[0].getAttribute('aria-label');
    });

    expect(selectedColorAfterEachClick).toEqual(['RED', 'BLUE']);
  });

  it('selects BLUE without submitting or closing', () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    const onClose = jest.fn();
    const { getByRole } = render(
      <ConsoleStoryCreateModalDialog
        {...defaultProps}
        onSubmit={onSubmit}
        onClose={onClose}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'BLUE' }));
    expect(getByRole('button', { name: 'BLUE' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(getByRole('button', { name: 'RED' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('submits the trimmed name and selected BLUE color', async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    const { getByPlaceholderText, getByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} onSubmit={onSubmit} />,
    );
    fireEvent.click(getByRole('button', { name: 'BLUE' }));
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: '  New story  ' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('New story', 'BLUE'),
    );
  });

  it('does not submit a whitespace-only name', () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    const { getByPlaceholderText, getByRole, getByText } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} onSubmit={onSubmit} />,
    );
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: '   ' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    expect(getByText('Story name is required')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('calls onClose after a successful submit', async () => {
    const onClose = jest.fn();
    const { getByPlaceholderText, getByRole } = render(
      <ConsoleStoryCreateModalDialog
        {...defaultProps}
        onSubmit={() => Promise.resolve()}
        onClose={onClose}
      />,
    );
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: 'My story' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('shows a validation error when Create is clicked with an empty name', () => {
    const { getByRole, getByText } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} />,
    );
    fireEvent.click(getByRole('button', { name: 'Create' }));
    expect(getByText('Story name is required')).toBeInTheDocument();
  });

  it('shows an API error when onSubmit rejects', async () => {
    const onSubmit = jest.fn().mockRejectedValue(new Error('API failure'));
    const { getByPlaceholderText, getByRole, findByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} onSubmit={onSubmit} />,
    );
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: 'Bad story' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    const alert = await findByRole('alert');
    expect(alert).toHaveTextContent('API failure');
  });

  it('calls onClose when Cancel is clicked', () => {
    const onClose = jest.fn();
    const { getByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} onClose={onClose} />,
    );
    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when the backdrop is clicked', () => {
    const onClose = jest.fn();
    const { getByRole } = render(
      <ConsoleStoryCreateModalDialog {...defaultProps} onClose={onClose} />,
    );
    fireEvent.click(getByRole('button', { name: 'Close dialog' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when Escape is pressed', () => {
    const onClose = jest.fn();
    render(
      <ConsoleStoryCreateModalDialog {...defaultProps} onClose={onClose} />,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
