import { fireEvent, render, screen, within } from '@testing-library/react';
import {
  IssueCreateProjectDropdown,
  type IssueCreateProjectDropdownProps,
} from './IssueCreateProjectDropdown';

const makeProps = (
  overrides: Partial<IssueCreateProjectDropdownProps> = {},
): IssueCreateProjectDropdownProps => ({
  pjcodes: ['acme', 'beta', 'gamma'],
  disabledPjcodes: ['gamma'],
  selectedPjcode: 'acme',
  isDestinationSelected: true,
  disabled: false,
  onSelectDestination: jest.fn(),
  onSelectProject: jest.fn(),
  ...overrides,
});

const trigger = (): HTMLElement =>
  screen.getByRole('button', { name: 'Project' });

describe('IssueCreateProjectDropdown', () => {
  it('renders a trigger labelled with the selected pjcode and a caret', () => {
    render(<IssueCreateProjectDropdown {...makeProps()} />);

    expect(trigger()).toHaveTextContent('acme ▾');
    expect(trigger()).toHaveAttribute('aria-haspopup', 'menu');
  });

  it('exposes the selected pjcode through the trigger title', () => {
    render(<IssueCreateProjectDropdown {...makeProps()} />);

    expect(trigger()).toHaveAttribute('title', 'Project: acme');
  });

  it('reflects whether the destination is selected on the trigger', () => {
    const { rerender } = render(
      <IssueCreateProjectDropdown {...makeProps()} />,
    );
    expect(trigger()).toHaveAttribute('aria-pressed', 'true');

    rerender(
      <IssueCreateProjectDropdown
        {...makeProps({ isDestinationSelected: false })}
      />,
    );

    expect(trigger()).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps the menu closed until the trigger is clicked', () => {
    render(<IssueCreateProjectDropdown {...makeProps()} />);

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('selects the project destination instead of opening the menu when another destination is selected', () => {
    const onSelectDestination = jest.fn();
    render(
      <IssueCreateProjectDropdown
        {...makeProps({ isDestinationSelected: false, onSelectDestination })}
      />,
    );

    fireEvent.click(trigger());

    expect(onSelectDestination).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens a menu named Select project listing every pjcode', () => {
    render(<IssueCreateProjectDropdown {...makeProps()} />);

    fireEvent.click(trigger());

    const menu = screen.getByRole('menu', { name: 'Select project' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('acme'),
      expect.stringContaining('beta'),
      expect.stringContaining('gamma'),
    ]);
  });

  it('labels only disabled projects with "disabled"', () => {
    render(<IssueCreateProjectDropdown {...makeProps()} />);

    fireEvent.click(trigger());

    const menu = screen.getByRole('menu', { name: 'Select project' });
    expect(
      within(menu).getByRole('menuitem', { name: /gamma.*disabled/i }),
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole('menuitem', { name: /^acme$/ }),
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole('menuitem', { name: /^beta$/ }),
    ).toBeInTheDocument();
  });

  it('calls onSelectProject with the clicked pjcode and closes the menu', () => {
    const onSelectProject = jest.fn();
    render(<IssueCreateProjectDropdown {...makeProps({ onSelectProject })} />);

    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole('menuitem', { name: /^beta$/ }));

    expect(onSelectProject).toHaveBeenCalledTimes(1);
    expect(onSelectProject).toHaveBeenCalledWith('beta');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('calls onSelectProject for a disabled project', () => {
    const onSelectProject = jest.fn();
    render(<IssueCreateProjectDropdown {...makeProps({ onSelectProject })} />);

    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole('menuitem', { name: /gamma/ }));

    expect(onSelectProject).toHaveBeenCalledWith('gamma');
  });

  it('closes the menu when the trigger is clicked again', () => {
    render(<IssueCreateProjectDropdown {...makeProps()} />);

    fireEvent.click(trigger());
    fireEvent.click(trigger());

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes the menu on a mousedown outside of it', () => {
    render(
      <div>
        <p>outside area</p>
        <IssueCreateProjectDropdown {...makeProps()} />
      </div>,
    );
    fireEvent.click(trigger());
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByText('outside area'));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('keeps the menu open on a mousedown inside of it', () => {
    render(<IssueCreateProjectDropdown {...makeProps()} />);
    fireEvent.click(trigger());

    fireEvent.mouseDown(screen.getByRole('menu'));

    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('does not open the menu when disabled', () => {
    render(<IssueCreateProjectDropdown {...makeProps({ disabled: true })} />);

    expect(trigger()).toBeDisabled();
    fireEvent.click(trigger());

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
