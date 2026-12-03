import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render } from '@testing-library/react';
import type { ConsoleTimerHeaderView } from '../../logic/consoleTimerHeader';
import { DEFAULT_TIMER_MINUTES } from '../../logic/timerSettings';
import { ConsoleTimerSettingsModalDialog } from './ConsoleTimerSettingsModalDialog';

const baseProps = {
  isOpen: false,
  isTimerActive: false,
  timerMode: false,
  projectMinutes: {},
  pjcodes: ['alpha', 'beta', 'gamma'],
  isLoadingPjcodes: false,
  onOpen: jest.fn(),
  onToggleTimerMode: jest.fn(),
  onChangeMinutes: jest.fn(),
  commentOldestCount: 2,
  commentLatestCount: 2,
  onChangeCommentOldestCount: jest.fn(),
  onChangeCommentLatestCount: jest.fn(),
  onSave: jest.fn(),
  onClose: jest.fn(),
};

describe('ConsoleTimerSettingsModalDialog', () => {
  let originalInnerWidth: number;

  beforeEach(() => {
    jest.clearAllMocks();
    originalInnerWidth = window.innerWidth;
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: originalInnerWidth,
    });
  });

  it('renders the timer button when the dialog is closed', () => {
    const { getByRole, queryByRole } = render(
      <ConsoleTimerSettingsModalDialog {...baseProps} isOpen={false} />,
    );
    expect(getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(queryByRole('dialog')).toBeNull();
  });

  it('renders the timer button when the dialog is open', () => {
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog {...baseProps} isOpen={true} />,
    );
    expect(getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('calls onOpen when the timer button is clicked', () => {
    const onOpen = jest.fn();
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={false}
        onOpen={onOpen}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Settings' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('renders the dialog when isOpen is true', () => {
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog {...baseProps} isOpen={true} />,
    );
    expect(getByRole('dialog')).toBeInTheDocument();
    expect(getByRole('dialog')).toHaveAttribute('aria-label', 'Settings');
  });

  it('adds active class to the button when isTimerActive is true', () => {
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={false}
        isTimerActive={true}
      />,
    );
    expect(getByRole('button', { name: 'Settings' })).toHaveClass(
      'console-timer-settings-button--active',
    );
  });

  it('does not add active class to the button when isTimerActive is false', () => {
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={false}
        isTimerActive={false}
      />,
    );
    expect(getByRole('button', { name: 'Settings' })).not.toHaveClass(
      'console-timer-settings-button--active',
    );
  });

  it('shows loading state when isLoadingPjcodes is true and no projects are held', () => {
    const { getByText, queryByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={[]}
        isLoadingPjcodes={true}
      />,
    );
    expect(getByText('Loading projects...')).toBeInTheDocument();
    expect(queryByRole('table')).toBeNull();
  });

  it('keeps the held project rows visible while a refresh is in flight', () => {
    const { queryByText, getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        isLoadingPjcodes={true}
      />,
    );
    expect(queryByText('Loading projects...')).toBeNull();
    expect(getByRole('table')).toBeInTheDocument();
  });

  it('shows an error and a retry button instead of an empty table when the project list failed to load', () => {
    const onRetryProjects = jest.fn();
    const { getByRole, queryByRole, queryByText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={[]}
        isLoadingPjcodes={false}
        projectListError={new Error('HTTP 503')}
        onRetryProjects={onRetryProjects}
      />,
    );
    expect(getByRole('alert')).toHaveTextContent(
      'Failed to load projects. Retrying automatically.',
    );
    expect(queryByRole('table')).toBeNull();
    expect(queryByText('Loading projects...')).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Retry' }));
    expect(onRetryProjects).toHaveBeenCalledTimes(1);
  });

  it('shows loading instead of the error while a retry is in flight', () => {
    const { getByText, queryByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={[]}
        isLoadingPjcodes={true}
        projectListError={new Error('HTTP 503')}
      />,
    );
    expect(getByText('Loading projects...')).toBeInTheDocument();
    expect(queryByRole('alert')).toBeNull();
  });

  it('renders per-project minute inputs when loaded', () => {
    const { getByLabelText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha', 'beta']}
        projectMinutes={{ alpha: 5, beta: 0 }}
      />,
    );
    expect(getByLabelText('alpha')).toHaveValue(5);
    expect(getByLabelText('beta')).toHaveValue(null);
  });

  it('displays empty input for projects with 0 minutes so users can type without deleting a zero first', () => {
    const { getByLabelText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha', 'beta']}
        projectMinutes={{ alpha: 10, beta: 0 }}
      />,
    );
    expect(getByLabelText('alpha')).toHaveValue(10);
    expect(getByLabelText('beta')).toHaveValue(null);
  });

  it('renders the timer mode toggle after the project list', () => {
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{ alpha: 5 }}
      />,
    );
    const timerSwitch = getByRole('switch', { name: 'Timer Mode' });
    const projectTable = getByRole('table');
    expect(
      projectTable.compareDocumentPosition(timerSwitch) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows "Skip" label for projects with 0 minutes', () => {
    const { getAllByText, queryByText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha', 'beta']}
        projectMinutes={{ alpha: 5, beta: 0 }}
      />,
    );
    expect(getAllByText('Skip')).toHaveLength(1);
    expect(queryByText('min')).toBeInTheDocument();
  });

  it('calls onSave when "Save and Close" is clicked', () => {
    const onSave = jest.fn();
    const { getByText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        onSave={onSave}
      />,
    );
    fireEvent.click(getByText('Save and Close'));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('calls onToggleTimerMode when the timer mode switch is clicked', () => {
    const onToggleTimerMode = jest.fn();
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        timerMode={false}
        onToggleTimerMode={onToggleTimerMode}
      />,
    );
    fireEvent.click(getByRole('switch', { name: 'Timer Mode' }));
    expect(onToggleTimerMode).toHaveBeenCalledWith(true);
  });

  it('calls onChangeMinutes when a minutes input changes', () => {
    const onChangeMinutes = jest.fn();
    const { getByLabelText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{ alpha: 5 }}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.change(getByLabelText('alpha'), { target: { value: '10' } });
    expect(onChangeMinutes).toHaveBeenCalledWith('alpha', 10);
  });

  it('calls onChangeMinutes with incremented value when the increase button is clicked', () => {
    const onChangeMinutes = jest.fn();
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{ alpha: 5 }}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.click(
      getByRole('button', { name: 'Increase minutes for alpha' }),
    );
    expect(onChangeMinutes).toHaveBeenCalledWith('alpha', 6);
  });

  it('calls onChangeMinutes with decremented value when the decrease button is clicked', () => {
    const onChangeMinutes = jest.fn();
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{ alpha: 5 }}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.click(
      getByRole('button', { name: 'Decrease minutes for alpha' }),
    );
    expect(onChangeMinutes).toHaveBeenCalledWith('alpha', 4);
  });

  it('does not decrease below 0 when the decrease button is clicked at 0 minutes', () => {
    const onChangeMinutes = jest.fn();
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{ alpha: 0 }}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.click(
      getByRole('button', { name: 'Decrease minutes for alpha' }),
    );
    expect(onChangeMinutes).toHaveBeenCalledWith('alpha', 0);
  });

  it('does not increase above 999 when the increase button is clicked at 999 minutes', () => {
    const onChangeMinutes = jest.fn();
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{ alpha: 999 }}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.click(
      getByRole('button', { name: 'Increase minutes for alpha' }),
    );
    expect(onChangeMinutes).toHaveBeenCalledWith('alpha', 999);
  });

  it('calls onClose when the backdrop is clicked', () => {
    const onClose = jest.fn();
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        onClose={onClose}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Close settings' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders input with DEFAULT_TIMER_MINUTES value for a project absent from projectMinutes', () => {
    const { getByLabelText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{}}
      />,
    );
    expect(getByLabelText('alpha')).toHaveValue(DEFAULT_TIMER_MINUTES);
  });

  it('calls onChangeMinutes with DEFAULT_TIMER_MINUTES minus 1 when decrease is clicked for unconfigured project', () => {
    const onChangeMinutes = jest.fn();
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{}}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.click(
      getByRole('button', { name: 'Decrease minutes for alpha' }),
    );
    expect(onChangeMinutes).toHaveBeenCalledWith(
      'alpha',
      DEFAULT_TIMER_MINUTES - 1,
    );
  });

  it('calls onChangeMinutes with DEFAULT_TIMER_MINUTES plus 1 when increase is clicked for unconfigured project', () => {
    const onChangeMinutes = jest.fn();
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{}}
        onChangeMinutes={onChangeMinutes}
      />,
    );
    fireEvent.click(
      getByRole('button', { name: 'Increase minutes for alpha' }),
    );
    expect(onChangeMinutes).toHaveBeenCalledWith(
      'alpha',
      DEFAULT_TIMER_MINUTES + 1,
    );
  });

  it('shows min label for a project absent from projectMinutes', () => {
    const { queryByText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha']}
        projectMinutes={{}}
      />,
    );
    expect(queryByText('min')).toBeInTheDocument();
    expect(queryByText('Skip')).toBeNull();
  });

  it('renders DEFAULT_TIMER_MINUTES value for all projects when projectMinutes is completely empty', () => {
    const { getByLabelText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha', 'beta', 'gamma']}
        projectMinutes={{}}
      />,
    );
    expect(getByLabelText('alpha')).toHaveValue(DEFAULT_TIMER_MINUTES);
    expect(getByLabelText('beta')).toHaveValue(DEFAULT_TIMER_MINUTES);
    expect(getByLabelText('gamma')).toHaveValue(DEFAULT_TIMER_MINUTES);
  });

  it('shows min label for every project and no Skip when projectMinutes is completely empty', () => {
    const { getAllByText, queryByText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        pjcodes={['alpha', 'beta', 'gamma']}
        projectMinutes={{}}
      />,
    );
    expect(getAllByText('min')).toHaveLength(3);
    expect(queryByText('Skip')).toBeNull();
  });

  it('clamps dialog right position so dialog stays within viewport when button is near the left edge', async () => {
    const testViewportWidth = 500;
    const buttonRight = 35;
    const cssDialogMinWidth = 280;
    const edgeMargin = 8;
    const maxAllowedRight = testViewportWidth - cssDialogMinWidth - edgeMargin;

    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: testViewportWidth,
    });

    const { getByRole, rerender } = render(
      <ConsoleTimerSettingsModalDialog {...baseProps} isOpen={false} />,
    );

    const settingsButton = getByRole('button', { name: 'Settings' });
    jest.spyOn(settingsButton, 'getBoundingClientRect').mockReturnValue({
      right: buttonRight,
      bottom: 40,
      top: 10,
      left: 5,
      width: 30,
      height: 30,
      x: 5,
      y: 10,
      toJSON: () => ({}),
    } as DOMRect);

    await act(async () => {
      rerender(
        <ConsoleTimerSettingsModalDialog {...baseProps} isOpen={true} />,
      );
    });

    const dialog = getByRole('dialog');
    const rightValue = parseFloat((dialog as HTMLElement).style.right);
    expect(rightValue).toBeLessThanOrEqual(maxAllowedRight);
  });

  it.each([
    { tone: 'normal', timeText: '12:34', nextText: 'beta' },
    { tone: 'warning', timeText: '00:59', nextText: 'gamma' },
    { tone: 'danger', timeText: 'next submit', nextText: 'alpha' },
    { tone: 'muted', timeText: '00:00', nextText: 'none' },
  ] as ConsoleTimerHeaderView[])(
    'renders a $tone timer header view',
    (view) => {
      const { getByRole } = render(
        <ConsoleTimerSettingsModalDialog
          {...baseProps}
          timerHeaderView={view}
        />,
      );
      const button = getByRole('button', { name: 'Settings' });
      expect(button).toHaveAttribute('data-tone', view.tone);
      expect(button).toHaveTextContent(view.timeText);
      expect(button).toHaveTextContent(view.nextText);
    },
  );

  describe('timer header styling in the real stylesheet', () => {
    const INDEX_CSS_PATH = join(__dirname, '..', '..', '..', '..', 'index.css');
    let styleElement: HTMLStyleElement;

    beforeAll(() => {
      const css = readFileSync(INDEX_CSS_PATH, 'utf-8');
      const timerStart = css.indexOf('.console-timer-settings-button {');
      const timerEnd = css.indexOf('.console-timer-settings-overlay {');
      styleElement = document.createElement('style');
      styleElement.textContent = css.slice(timerStart, timerEnd);
      document.head.appendChild(styleElement);
    });

    afterAll(() => {
      styleElement.remove();
    });

    it.each([
      {
        tone: 'normal',
        timeText: '12:34',
        nextText: 'beta',
        buttonColor: 'rgb(230, 237, 243)',
        pillBorderColor: 'rgb(48, 54, 61)',
        nextColor: 'rgb(201, 209, 217)',
        arrowColor: 'rgb(110, 118, 129)',
      },
      {
        tone: 'warning',
        timeText: '00:42',
        nextText: 'beta',
        buttonColor: 'rgb(210, 153, 34)',
        pillBorderColor: 'rgb(48, 54, 61)',
        nextColor: 'rgb(210, 153, 34)',
        arrowColor: 'rgb(110, 118, 129)',
      },
      {
        tone: 'danger',
        timeText: 'next submit',
        nextText: 'beta',
        buttonColor: 'rgb(248, 81, 73)',
        pillBorderColor: 'rgb(248, 81, 73)',
        nextColor: 'rgb(248, 81, 73)',
        arrowColor: 'rgb(248, 81, 73)',
      },
      {
        tone: 'muted',
        timeText: '12:34',
        nextText: 'none',
        buttonColor: 'rgb(139, 148, 158)',
        pillBorderColor: 'rgb(48, 54, 61)',
        nextColor: 'rgb(139, 148, 158)',
        arrowColor: 'rgb(139, 148, 158)',
      },
    ])(
      'draws the $tone header with the approved colors, bold time, and rounded outline',
      ({
        tone,
        timeText,
        nextText,
        buttonColor,
        pillBorderColor,
        nextColor,
        arrowColor,
      }) => {
        const { getByRole, container } = render(
          <ConsoleTimerSettingsModalDialog
            {...baseProps}
            timerHeaderView={
              { tone, timeText, nextText } as ConsoleTimerHeaderView
            }
          />,
        );
        const button = getByRole('button', { name: 'Settings' });
        const pill = container.querySelector<HTMLElement>(
          '.console-timer-settings-button-pill',
        );
        const time = container.querySelector<HTMLElement>(
          '.console-timer-settings-button-time',
        );
        const arrow = container.querySelector<HTMLElement>(
          '.console-timer-settings-button-arrow',
        );
        const next = container.querySelector<HTMLElement>(
          '.console-timer-settings-button-next',
        );
        expect(pill).not.toBeNull();
        expect(time).not.toBeNull();
        expect(arrow).not.toBeNull();
        expect(next).not.toBeNull();
        expect(getComputedStyle(button).color).toBe(buttonColor);
        expect(getComputedStyle(pill as HTMLElement).borderTopColor).toBe(
          pillBorderColor,
        );
        expect(getComputedStyle(pill as HTMLElement).borderTopWidth).toBe(
          '1px',
        );
        expect(getComputedStyle(pill as HTMLElement).borderRadius).toBe(
          '999px',
        );
        expect(getComputedStyle(time as HTMLElement).fontWeight).toBe('700');
        expect(getComputedStyle(next as HTMLElement).color).toBe(nextColor);
        expect(getComputedStyle(arrow as HTMLElement).color).toBe(arrowColor);
      },
    );
  });

  it('renders only the timer icon when the timer header view is null', () => {
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog {...baseProps} timerHeaderView={null} />,
    );
    expect(getByRole('button', { name: 'Settings' })).toHaveTextContent('⏱');
    expect(getByRole('button', { name: 'Settings' }).textContent).toBe('⏱');
  });

  it('calls onOpen when the timer button with a view is clicked', () => {
    const onOpen = jest.fn();
    const view: ConsoleTimerHeaderView = {
      tone: 'normal',
      timeText: '04:59',
      nextText: 'beta',
    };
    const { getByRole } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        onOpen={onOpen}
        timerHeaderView={view}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Settings' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe('ConsoleTimerSettingsModalDialog comment fold inputs', () => {
  it('shows the saved Oldest and Latest counts under the Comments section', () => {
    const { getByLabelText, getByText } = render(
      <ConsoleTimerSettingsModalDialog
        {...baseProps}
        isOpen={true}
        commentOldestCount={3}
        commentLatestCount={4}
      />,
    );
    expect(getByText('Comments')).toBeInTheDocument();
    expect(getByLabelText('Oldest')).toHaveValue(3);
    expect(getByLabelText('Latest')).toHaveValue(4);
  });

  it.each([
    {
      label: 'Oldest',
      input: '5',
      expected: 5,
      handler: 'onChangeCommentOldestCount',
    },
    {
      label: 'Oldest',
      input: '-1',
      expected: 0,
      handler: 'onChangeCommentOldestCount',
    },
    {
      label: 'Oldest',
      input: '',
      expected: 0,
      handler: 'onChangeCommentOldestCount',
    },
    {
      label: 'Latest',
      input: '0',
      expected: 0,
      handler: 'onChangeCommentLatestCount',
    },
    {
      label: 'Latest',
      input: '7',
      expected: 7,
      handler: 'onChangeCommentLatestCount',
    },
  ])(
    'reports $label=$input as $expected through $handler',
    ({ label, input, expected, handler }) => {
      const onChange = jest.fn();
      const { getByLabelText } = render(
        <ConsoleTimerSettingsModalDialog
          {...baseProps}
          isOpen={true}
          onChangeCommentOldestCount={
            handler === 'onChangeCommentOldestCount' ? onChange : jest.fn()
          }
          onChangeCommentLatestCount={
            handler === 'onChangeCommentLatestCount' ? onChange : jest.fn()
          }
        />,
      );
      fireEvent.change(getByLabelText(label), { target: { value: input } });
      expect(onChange).toHaveBeenCalledWith(expected);
    },
  );
});
