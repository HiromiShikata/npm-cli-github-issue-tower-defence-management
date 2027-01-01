import { fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleTabName } from '../../logic/types';
import { ConsoleTabList } from './ConsoleTabList';

const counts: Record<ConsoleTabName, number> = {
  'workflow-blocker': 4,
  prs: 3,
  'failed-preparation': 0,
  'todo-by-human': 2,
  queued: 0,
  stories: 0,
};

const GENERATED_AT = '2026-06-19T08:42:11.000Z';
const NOW_30S_LATER = Date.parse('2026-06-19T08:42:41.000Z');

const baseProps = {
  pjcode: 'acme',
  pjcodes: ['acme', 'beta', 'gamma', 'delta', 'epsilon'],
  disabledPjcodes: [] as string[],
  generatedAt: GENERATED_AT,
  fromCache: false,
  tabHref: (tab: ConsoleTabName) => `/projects/acme/${tab}`,
  onSelectTab: () => {},
  onSelectProject: () => {},
  now: NOW_30S_LATER,
};

const mockVersionSelectorLayout = (input: {
  topWidth: number;
  topLeft?: number;
  topTop?: number;
  topHeight?: number;
  selectorWidth?: number;
  heldSlotLeft?: number;
  topRowChildRight?: number;
  scrollWidth?: number;
}) => {
  const topLeft = input.topLeft ?? 10;
  const topTop = input.topTop ?? 20;
  const topHeight = input.topHeight ?? 70;
  const selectorWidth = input.selectorWidth ?? 40;
  jest.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    if (
      element instanceof HTMLElement &&
      element.classList.contains('console-tabbar-top')
    ) {
      return {
        columnGap: '12px',
        paddingLeft: '8px',
        paddingRight: '8px',
      } as CSSStyleDeclaration;
    }
    return {} as CSSStyleDeclaration;
  });
  jest
    .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    .mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('console-tabbar-top') ? input.topWidth : 0;
    });
  jest
    .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
    .mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('console-tabbar-top')) return 0;
      return input.scrollWidth ?? input.topWidth;
    });
  jest
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('console-tabbar-top')) {
        return {
          left: topLeft,
          top: topTop,
          right: topLeft + input.topWidth,
          bottom: topTop + topHeight,
          width: input.topWidth,
          height: topHeight,
        } as DOMRect;
      }
      if (this.classList.contains('console-tab-version-selector')) {
        return {
          left: 0,
          top: 0,
          right: selectorWidth,
          bottom: 40,
          width: selectorWidth,
          height: 40,
        } as DOMRect;
      }
      if (this.classList.contains('console-tab-held-slot')) {
        const left = input.heldSlotLeft ?? topLeft + input.topWidth - 60;
        return {
          left,
          top: topTop,
          right: left + 56,
          bottom: topTop + 40,
          width: 56,
          height: 40,
        } as DOMRect;
      }
      return {
        left: 0,
        top: 0,
        right: input.topRowChildRight ?? 100,
        bottom: 40,
        width: input.topRowChildRight ?? 100,
        height: 40,
      } as DOMRect;
    });
  jest
    .spyOn(HTMLElement.prototype, 'offsetTop', 'get')
    .mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('console-tabbar-top') ? topTop : 0;
    });
  jest
    .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
    .mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('console-tabbar-top') ? topHeight : 0;
    });
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('ConsoleTabList badge counts', () => {
  it('shows the display badge count while the tab presence uses the unfiltered counts', () => {
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={{ ...counts, stories: 3 }}
        badgeCounts={{ ...counts, stories: 1 }}
      />,
    );
    const storiesBadge = getByText('Stories')
      .closest('a')
      ?.querySelector('.console-tab-badge');
    expect(storiesBadge?.textContent).toBe('1');
  });

  it('keeps the Stories tab with badge 0 when the unfiltered count is positive', () => {
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={{ ...counts, stories: 3 }}
        badgeCounts={{ ...counts, stories: 0 }}
      />,
    );
    const storiesBadge = getByText('Stories')
      .closest('a')
      ?.querySelector('.console-tab-badge');
    expect(storiesBadge?.textContent).toBe('0');
    expect(storiesBadge).toHaveAttribute('data-zero', 'true');
  });

  it('hides the Stories tab when the unfiltered count is zero even if the badge count is positive', () => {
    const { queryByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={{ ...counts, stories: 0 }}
        badgeCounts={{ ...counts, stories: 2 }}
      />,
    );
    expect(queryByText('Stories')).toBeNull();
  });
});

describe('ConsoleTabList', () => {
  it('hides zero-count tabs while showing non-zero tabs', () => {
    const { queryByText } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(queryByText('Awaiting Owner')).not.toBeNull();
    expect(queryByText('Todo by human')).not.toBeNull();
    expect(queryByText('Triage')).toBeNull();
    expect(queryByText('Failed Preparation')).toBeNull();
  });

  it('keeps the active tab visible even when its count is zero', () => {
    const { getByText, queryByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="failed-preparation"
        counts={counts}
      />,
    );
    const activeBadge = getByText('Failed Preparation')
      .closest('a')
      ?.querySelector('.console-tab-badge');
    expect(activeBadge).toHaveAttribute('data-zero', 'true');
    expect(activeBadge?.textContent).toBe('0');
    expect(getByText('Failed Preparation').closest('a')).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(queryByText('Triage')).toBeNull();
  });

  it('marks the active tab as the current page', () => {
    const { getByText } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(getByText('Awaiting Owner').closest('a')).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('does not render an item-count sub-heading', () => {
    const { container } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(container.querySelector('.console-tab-count-heading')).toBeNull();
  });

  it('renders the project switcher in the top row and tabs in the bottom row', () => {
    const { container } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    const topRow = container.querySelector('.console-tabbar-top');
    const bottomRow = container.querySelector('.console-tabbar-bottom');
    expect(topRow?.querySelector('.console-tab-pjname')).not.toBeNull();
    expect(topRow?.querySelector('.console-tab')).toBeNull();
    expect(bottomRow?.querySelector('.console-tab')).not.toBeNull();
    expect(bottomRow?.querySelector('.console-tab-pjname')).toBeNull();
  });

  it('renders the Todo by human tab as the leftmost visible tab', () => {
    const { getByText } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    const tabBar = getByText('Todo by human').closest('nav');
    const labels = Array.from(
      tabBar?.querySelectorAll('.console-tab-label') ?? [],
    ).map((node) => node.textContent);
    const todoByHumanIndex = labels.indexOf('Todo by human');
    expect(todoByHumanIndex).toBe(0);
  });

  it('renders the project code and snapshot age as relative time', () => {
    const { getByText } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(getByText('acme')).toBeInTheDocument();
    expect(getByText('snapshot: 30s ago')).toBeInTheDocument();
  });

  it('exposes the absolute timestamp in the title attribute of the snapshot info', () => {
    const { container } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    const genInfo = container.querySelector('.console-tab-geninfo');
    expect(genInfo).toHaveAttribute('title', GENERATED_AT);
  });

  it('uses the exact lowercase Todo by human label', () => {
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="todo-by-human"
        counts={counts}
      />,
    );
    expect(getByText('Todo by human')).toBeInTheDocument();
  });

  it('reports the selected tab', () => {
    const onSelectTab = jest.fn();
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        onSelectTab={onSelectTab}
      />,
    );
    fireEvent.click(getByText('Todo by human'));
    expect(onSelectTab).toHaveBeenCalledWith('todo-by-human');
  });

  it('prefixes the snapshot info with "(cached)" and sets data-from-cache when data is from cache', () => {
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        fromCache={true}
      />,
    );
    const genInfo = getByText('(cached) snapshot: 30s ago');
    expect(genInfo).toBeInTheDocument();
    expect(genInfo).toHaveAttribute('data-from-cache', 'true');
  });

  it('omits the cache prefix and data-from-cache attribute when data is from the network', () => {
    const { getByText, queryByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        fromCache={false}
      />,
    );
    expect(getByText('snapshot: 30s ago')).toBeInTheDocument();
    expect(queryByText('(cached) snapshot: 30s ago')).toBeNull();
    expect(document.querySelector('[data-from-cache]')).toBeNull();
  });

  it('renders all multiple buttons within console-tab-settings span when multiple settingsButtons are provided', () => {
    const { getByTestId, container } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        settingsButton={
          <>
            <button type="button" data-testid="settings-btn-1">
              ⏱
            </button>
            <button type="button" data-testid="settings-btn-2">
              ⚙
            </button>
            <button type="button" data-testid="settings-btn-3">
              +
            </button>
          </>
        }
      />,
    );
    const settingsSpan = container.querySelector('.console-tab-settings');
    expect(settingsSpan).not.toBeNull();
    expect(settingsSpan?.contains(getByTestId('settings-btn-1'))).toBe(true);
    expect(settingsSpan?.contains(getByTestId('settings-btn-2'))).toBe(true);
    expect(settingsSpan?.contains(getByTestId('settings-btn-3'))).toBe(true);
  });

  it('renders the settingsButton prop in the top row when provided', () => {
    const { getByTestId } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        settingsButton={
          <button type="button" data-testid="settings-btn">
            ⚙
          </button>
        }
      />,
    );
    const btn = getByTestId('settings-btn');
    expect(btn).toBeInTheDocument();
    expect(btn.closest('.console-tabbar-top')).not.toBeNull();
  });

  it('does not render a settings slot when settingsButton is not provided', () => {
    const { container } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(container.querySelector('.console-tab-settings')).toBeNull();
  });

  it('opens the project dropdown when the pjcode button is clicked', () => {
    const { getByRole, baseElement } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(
      baseElement.querySelector('.console-tab-pjname-dropdown'),
    ).toBeNull();
    fireEvent.click(getByRole('button', { name: /acme/i }));
    expect(
      baseElement.querySelector('.console-tab-pjname-dropdown'),
    ).toBeInTheDocument();
  });

  it('lists all pjcodes in the dropdown', () => {
    const { getByRole, baseElement } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    fireEvent.click(getByRole('button', { name: /acme/i }));
    const options = Array.from(
      baseElement.querySelectorAll('.console-tab-pjname-option'),
    );
    expect(options.map((o) => o.textContent)).toEqual([
      'acme',
      'beta',
      'gamma',
      'delta',
      'epsilon',
    ]);
  });

  it('calls onSelectProject with the chosen pjcode when a dropdown option is clicked', () => {
    const onSelectProject = jest.fn();
    const { getByRole, getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        onSelectProject={onSelectProject}
      />,
    );
    fireEvent.click(getByRole('button', { name: /acme/i }));
    fireEvent.click(getByText('gamma'));
    expect(onSelectProject).toHaveBeenCalledWith('gamma');
  });

  it('closes the dropdown after a project option is selected', () => {
    const { getByRole, getByText, baseElement } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    fireEvent.click(getByRole('button', { name: /acme/i }));
    expect(
      baseElement.querySelector('.console-tab-pjname-dropdown'),
    ).toBeInTheDocument();
    fireEvent.click(getByText('gamma'));
    expect(
      baseElement.querySelector('.console-tab-pjname-dropdown'),
    ).toBeNull();
  });

  it('closes the dropdown when the active project changes via a rerender without any click', () => {
    const { getByRole, baseElement, rerender } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    fireEvent.click(getByRole('button', { name: /acme/i }));
    expect(
      baseElement.querySelector('.console-tab-pjname-dropdown'),
    ).toBeInTheDocument();
    rerender(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        pjcode="beta"
      />,
    );
    expect(
      baseElement.querySelector('.console-tab-pjname-dropdown'),
    ).toBeNull();
  });

  it('closes the dropdown when a mousedown event occurs outside the dropdown and the button', () => {
    const { getByRole, baseElement } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    fireEvent.click(getByRole('button', { name: /acme/i }));
    expect(
      baseElement.querySelector('.console-tab-pjname-dropdown'),
    ).toBeInTheDocument();
    const tabBar = baseElement.querySelector('.console-tabbar') as HTMLElement;
    fireEvent.mouseDown(tabBar);
    expect(
      baseElement.querySelector('.console-tab-pjname-dropdown'),
    ).toBeNull();
  });

  it('positions the dropdown left-anchored to the button when opened', () => {
    const { getByRole, baseElement } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    const btn = getByRole('button', { name: /acme/i });
    jest.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      left: 42,
      right: 120,
      bottom: 50,
      top: 20,
      width: 78,
      height: 30,
      x: 42,
      y: 20,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent.click(btn);
    const dropdown = baseElement.querySelector(
      '.console-tab-pjname-dropdown',
    ) as HTMLElement;
    expect(dropdown.style.left).toBe('42px');
    expect(dropdown.style.right).toBe('');
  });

  it('renders a fleet task create button when onFleetTaskCreate is provided', () => {
    const onFleetTaskCreate = jest.fn();
    const { getByRole } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        onFleetTaskCreate={onFleetTaskCreate}
      />,
    );
    const button = getByRole('button', { name: /create fleet task/i });
    expect(button).toBeInTheDocument();
  });

  it('calls onFleetTaskCreate when the fleet task create button is clicked', () => {
    const onFleetTaskCreate = jest.fn();
    const { getByRole } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        onFleetTaskCreate={onFleetTaskCreate}
      />,
    );
    fireEvent.click(getByRole('button', { name: /create fleet task/i }));
    expect(onFleetTaskCreate).toHaveBeenCalledTimes(1);
  });

  it('renders the fleet task create button with the circled-plus icon to distinguish it from the project task create button', () => {
    const { getByRole } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        onFleetTaskCreate={jest.fn()}
      />,
    );
    const button = getByRole('button', { name: /create fleet task/i });
    expect(button.textContent).toBe('⊕');
  });

  it('does not render the fleet task create button when onFleetTaskCreate is null', () => {
    const { container } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        onFleetTaskCreate={null}
      />,
    );
    expect(
      container.querySelector('.console-tab-fleet-task-create-link'),
    ).toBeNull();
  });

  it('does not render the fleet task create button when onFleetTaskCreate is not provided', () => {
    const { container } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(
      container.querySelector('.console-tab-fleet-task-create-link'),
    ).toBeNull();
  });

  it('renders a project link that opens in a new tab when projectUrl is set', () => {
    const url = 'https://github.com/users/HiromiShikata/projects/48';
    const { getByRole } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        projectUrl={url}
      />,
    );
    const link = getByRole('link', { name: /open github project/i });
    expect(link).toHaveAttribute('href', url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });

  it('renders the project link at the top-bar level, outside the pjname container', () => {
    const url = 'https://github.com/users/HiromiShikata/projects/48';
    const { getByRole, container } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        projectUrl={url}
      />,
    );
    const link = getByRole('link', { name: /open github project/i });
    expect(link.closest('.console-tab-pjname')).toBeNull();
    expect(container.querySelector('.console-tab-project-link')).toBe(link);
  });

  it('does not render the project link when projectUrl is null', () => {
    const { container } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        projectUrl={null}
      />,
    );
    expect(container.querySelector('.console-tab-project-link')).toBeNull();
  });

  it('does not render the project link when projectUrl is not provided', () => {
    const { container } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(container.querySelector('.console-tab-project-link')).toBeNull();
  });

  it('sets data-active only on the active tab and not on other visible tabs', () => {
    const { getByText } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(getByText('Awaiting Owner').closest('a')).toHaveAttribute(
      'data-active',
      'true',
    );
    expect(getByText('Workflow Blocker').closest('a')).not.toHaveAttribute(
      'data-active',
    );
    expect(getByText('Todo by human').closest('a')).not.toHaveAttribute(
      'data-active',
    );
  });
});

describe('ConsoleTabList disabledPjcodes styling (issue #2966)', () => {
  const getDropdownOption = (
    baseElement: HTMLElement,
    code: string,
  ): HTMLElement => {
    const options = Array.from(
      baseElement.querySelectorAll('.console-tab-pjname-option'),
    ) as HTMLElement[];
    const match = options.find((option) =>
      (option.textContent ?? '').startsWith(code),
    );
    if (match === undefined) {
      throw new Error(`dropdown option for ${code} not found`);
    }
    return match;
  };

  it.each([
    {
      name: 'table row 1: no project disabled, acme selected',
      pjcodes: ['acme', 'beta'],
      disabledPjcodes: [] as string[],
      selectedPjcode: 'acme',
      expectDisabledOptions: [] as string[],
      expectSelectorDisabled: false,
    },
    {
      name: 'table row 2: sandbox disabled, acme selected',
      pjcodes: ['acme', 'beta', 'sandbox'],
      disabledPjcodes: ['sandbox'],
      selectedPjcode: 'acme',
      expectDisabledOptions: ['sandbox'],
      expectSelectorDisabled: false,
    },
    {
      name: 'table row 3: sandbox disabled, sandbox selected',
      pjcodes: ['acme', 'beta', 'sandbox'],
      disabledPjcodes: ['sandbox'],
      selectedPjcode: 'sandbox',
      expectDisabledOptions: ['sandbox'],
      expectSelectorDisabled: true,
    },
    {
      name: 'table row 4: acme and sandbox disabled, beta selected',
      pjcodes: ['acme', 'beta', 'sandbox'],
      disabledPjcodes: ['acme', 'sandbox'],
      selectedPjcode: 'beta',
      expectDisabledOptions: ['acme', 'sandbox'],
      expectSelectorDisabled: false,
    },
    {
      name: 'table row 5: no document on disk for either project, acme selected',
      pjcodes: ['acme', 'beta'],
      disabledPjcodes: [] as string[],
      selectedPjcode: 'acme',
      expectDisabledOptions: [] as string[],
      expectSelectorDisabled: false,
    },
  ])(
    '$name',
    ({
      pjcodes,
      disabledPjcodes,
      selectedPjcode,
      expectDisabledOptions,
      expectSelectorDisabled,
    }) => {
      const { getByRole, baseElement } = render(
        <ConsoleTabList
          {...baseProps}
          activeTab="prs"
          counts={counts}
          pjcode={selectedPjcode}
          pjcodes={pjcodes}
          disabledPjcodes={disabledPjcodes}
        />,
      );

      const selectorButton = getByRole('button', {
        name: new RegExp(selectedPjcode, 'i'),
      });
      if (expectSelectorDisabled) {
        expect(selectorButton).toHaveAttribute('data-disabled', 'true');
        expect(selectorButton.textContent ?? '').toMatch(/disabled/i);
      } else {
        expect(selectorButton).not.toHaveAttribute('data-disabled');
        expect(selectorButton.textContent ?? '').not.toMatch(/disabled/i);
      }

      fireEvent.click(selectorButton);

      for (const code of pjcodes) {
        const option = getDropdownOption(baseElement, code);
        if (expectDisabledOptions.includes(code)) {
          expect(option).toHaveAttribute('data-disabled', 'true');
          expect(option.textContent ?? '').toMatch(/disabled/i);
        } else {
          expect(option).not.toHaveAttribute('data-disabled');
          expect(option.textContent ?? '').not.toMatch(/disabled/i);
        }
      }
    },
  );

  it('still calls onSelectProject and closes the dropdown when a disabled dropdown option is clicked (completion criterion 4)', () => {
    const onSelectProject = jest.fn();
    const { getByRole, baseElement } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        pjcode="acme"
        pjcodes={['acme', 'beta', 'sandbox']}
        disabledPjcodes={['sandbox']}
        onSelectProject={onSelectProject}
      />,
    );
    fireEvent.click(getByRole('button', { name: /acme/i }));
    const sandboxOption = getDropdownOption(baseElement, 'sandbox');
    fireEvent.click(sandboxOption);
    expect(onSelectProject).toHaveBeenCalledWith('sandbox');
    expect(
      baseElement.querySelector('.console-tab-pjname-dropdown'),
    ).toBeNull();
  });

  it('does not show a disabled label anywhere when disabledPjcodes is empty (completion criterion 5)', () => {
    const { baseElement, getByRole } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        pjcode="acme"
        pjcodes={['acme', 'beta']}
        disabledPjcodes={[]}
      />,
    );
    fireEvent.click(getByRole('button', { name: /acme/i }));
    expect(baseElement.textContent ?? '').not.toMatch(/disabled/i);
    expect(baseElement.querySelector('[data-disabled]')).toBeNull();
  });
});

describe('ConsoleTabList refresh info', () => {
  it('shows the age of the last successful refresh with the refresh interval', () => {
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        lastRefreshedAt={NOW_30S_LATER - 12000}
        refreshIntervalMs={60000}
      />,
    );

    expect(getByText('↻ 12s ago · 1m')).toBeInTheDocument();
  });

  it('shows only the age when no interval is given', () => {
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        lastRefreshedAt={NOW_30S_LATER - 90000}
      />,
    );

    expect(getByText('↻ 1m ago')).toBeInTheDocument();
  });

  it('shows nothing before the first successful refresh', () => {
    render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        lastRefreshedAt={null}
        refreshIntervalMs={60000}
      />,
    );

    expect(document.querySelector('.console-tab-refreshinfo')).toBeNull();
  });
});

describe('ConsoleTabList loading tabs', () => {
  it('keeps a tab listed in loadingTabs rendered while its count is 0', () => {
    const { queryByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        loadingTabs={['failed-preparation']}
      />,
    );
    expect(queryByText('Failed Preparation')).not.toBeNull();
  });

  it('shows the single-character loading marker as the badge of a loading tab with count 0', () => {
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        loadingTabs={['failed-preparation']}
      />,
    );
    const badge = getByText('Failed Preparation')
      .closest('a')
      ?.querySelector('.console-tab-badge');
    expect(badge?.textContent).toBe('…');
    expect(badge?.textContent).not.toBe('0');
  });

  it('sets aria-busy="true" on the anchor of a loading tab', () => {
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        loadingTabs={['failed-preparation']}
      />,
    );
    expect(getByText('Failed Preparation').closest('a')).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });

  it('shows the positive count instead of the loading marker when a loading tab has a positive count', () => {
    const { getByText } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="todo-by-human"
        counts={counts}
        loadingTabs={['prs']}
      />,
    );
    const badge = getByText('Awaiting Owner')
      .closest('a')
      ?.querySelector('.console-tab-badge');
    expect(badge?.textContent).toBe('3');
  });

  it.each([
    [0, false, false, false],
    [0, true, false, true],
    [2, false, false, true],
    [2, true, false, true],
    [0, false, true, true],
  ])(
    'with count %i, loading %s, active %s: Stories tab shown is %s',
    (count, loading, active, shown) => {
      const { queryByText } = render(
        <ConsoleTabList
          {...baseProps}
          activeTab={active ? 'stories' : 'prs'}
          counts={{ ...counts, stories: count }}
          loadingTabs={loading ? ['stories'] : []}
        />,
      );
      expect(queryByText('Stories') !== null).toBe(shown);
    },
  );
});

describe('ConsoleTabList held indicator placement', () => {
  it.each([
    ['console-tabbar-top', true],
    ['console-tabbar-bottom', false],
  ])(
    'places the held indicator inside %s, contained flag %s',
    (rowClassName, isInsideRow) => {
      const { container } = render(
        <ConsoleTabList
          {...baseProps}
          activeTab="prs"
          counts={counts}
          heldIndicator={<span data-testid="held-probe">Held probe</span>}
        />,
      );
      const row = container.querySelector(`.${rowClassName}`);
      const probe = container.querySelector('[data-testid="held-probe"]');
      expect(row).not.toBeNull();
      expect(probe).not.toBeNull();
      expect(row?.contains(probe) ?? false).toBe(isInsideRow);
    },
  );

  it('renders no held slot when heldIndicator is omitted', () => {
    const { container } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(container.querySelector('.console-tab-held-slot')).toBeNull();
  });

  it('places the held slot as the last child of the top row', () => {
    const { container } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        heldIndicator={<span data-testid="held-probe">Held probe</span>}
      />,
    );
    const topRow = container.querySelector('.console-tabbar-top');
    const lastChild = topRow?.lastElementChild;
    expect(lastChild?.classList.contains('console-tab-held-slot')).toBe(true);
    expect(
      lastChild?.querySelector('[data-testid="held-probe"]'),
    ).not.toBeNull();
  });

  it('places the selector in the upper row with inline right and top when it fits', () => {
    mockVersionSelectorLayout({ topWidth: 280, topRowChildRight: 230 });
    const { container, getByTestId } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        versionSelector={<span data-testid="version-selector" />}
      />,
    );
    const topRow = container.querySelector('.console-tabbar-top');
    const tabRow = container.querySelector('.console-tabbar-tabrow');
    const selector = topRow?.querySelector('.console-tab-version-selector');
    expect(selector?.getAttribute('style')).toBe('right: 8px; top: 35px;');
    expect(selector).toContainElement(getByTestId('version-selector'));
    expect(tabRow?.querySelector('.console-tab-version-slot')).toBeNull();
  });

  it('places the selector one gap left of the held indicator in the upper row when both fit', () => {
    mockVersionSelectorLayout({ topWidth: 400, heldSlotLeft: 350 });
    const { container } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        heldIndicator={<span data-testid="held-probe">Held probe</span>}
        versionSelector={<span data-testid="version-selector" />}
      />,
    );
    const topRow = container.querySelector('.console-tabbar-top');
    const selector = container.querySelector('.console-tab-version-selector');
    expect(selector?.closest('.console-tabbar-top')).toBe(topRow);
    expect(selector?.getAttribute('style')).toBe('right: 72px; top: 35px;');
    expect(topRow?.querySelector('.console-tab-held-slot')).not.toBeNull();
    expect(container.querySelector('.console-tab-version-slot')).toBeNull();
  });

  it('moves the selector around a held indicator added and removed after the first render', async () => {
    mockVersionSelectorLayout({ topWidth: 400, heldSlotLeft: 350 });
    const { container, rerender } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        versionSelector={<span data-testid="version-selector" />}
      />,
    );
    const selector = () =>
      container.querySelector('.console-tab-version-selector') as HTMLElement;

    expect(selector().style.right).toBe('8px');

    rerender(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        heldIndicator={<span data-testid="held-probe">Held probe</span>}
        versionSelector={<span data-testid="version-selector" />}
      />,
    );
    await waitFor(() => expect(selector().style.right).toBe('72px'));

    rerender(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        versionSelector={<span data-testid="version-selector" />}
      />,
    );
    await waitFor(() => expect(selector().style.right).toBe('8px'));
  });

  it('moves the selector to the tab row after upper-row content changes without a rerender', async () => {
    const layout = { topWidth: 400, topRowChildRight: 230 };
    mockVersionSelectorLayout(layout);
    const { container, getByTestId } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        settingsButton={
          <span data-testid="header-content">short header</span>
        }
        versionSelector={<span data-testid="version-selector" />}
      />,
    );
    const selector = container.querySelector('.console-tab-version-selector');
    expect(selector?.closest('.console-tabbar-top')).not.toBeNull();

    layout.topRowChildRight = 380;
    getByTestId('header-content').textContent = 'longer header content';

    await waitFor(() => {
      const selector = container.querySelector('.console-tab-version-selector');
      expect(selector?.closest('.console-tab-version-slot')).not.toBeNull();
    });
  });

  it('places the selector in the tab row when it does not fit in the upper row', () => {
    mockVersionSelectorLayout({ topWidth: 279, topRowChildRight: 230 });
    const { container } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        versionSelector={<span data-testid="version-selector" />}
      />,
    );
    const tabRow = container.querySelector('.console-tabbar-tabrow');
    const bottomRow = container.querySelector('.console-tabbar-bottom');
    const slot = tabRow?.querySelector('.console-tab-version-slot');
    const selector = container.querySelector('.console-tab-version-selector');
    expect(selector?.closest('.console-tab-version-slot')).toBe(slot);
    expect(selector?.closest('.console-tabbar-top')).toBeNull();
    expect(bottomRow?.nextElementSibling).toBe(slot);
  });

  it('places the selector in the tab row when the upper row overflows', () => {
    mockVersionSelectorLayout({ topWidth: 400, scrollWidth: 401 });
    const { container } = render(
      <ConsoleTabList
        {...baseProps}
        activeTab="prs"
        counts={counts}
        versionSelector={<span data-testid="version-selector" />}
      />,
    );
    const selector = container.querySelector('.console-tab-version-selector');
    expect(selector?.closest('.console-tab-version-slot')).not.toBeNull();
    expect(selector?.closest('.console-tabbar-top')).toBeNull();
  });

  it('does not render a version selector slot when it is absent', () => {
    const { container } = render(
      <ConsoleTabList {...baseProps} activeTab="prs" counts={counts} />,
    );
    expect(container.querySelector('.console-tab-version-selector')).toBeNull();
    expect(container.querySelector('.console-tab-version-slot')).toBeNull();
  });
});
