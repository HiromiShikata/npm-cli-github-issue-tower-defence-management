import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useEffect, useRef, useState } from 'react';
import type { ConsoleTabName } from '../../logic/types';
import { ConsoleTabList } from './ConsoleTabList';

const allPjcodes = ['acme', 'beta', 'gamma', 'delta', 'epsilon'];

const meta: Meta<typeof ConsoleTabList> = {
  title: 'Console/ConsoleTabList',
  component: ConsoleTabList,
  args: {
    pjcode: 'acme',
    pjcodes: allPjcodes,
    disabledPjcodes: [],
    generatedAt: '2026-06-19T08:42:11.000Z',
    fromCache: false,
    tabHref: (tab: ConsoleTabName) => `/projects/acme/${tab}`,
    onSelectTab: () => {},
    onSelectProject: () => {},
    now: Date.parse('2026-06-19T08:42:41.000Z'),
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleTabList>;

const counts: Record<ConsoleTabName, number> = {
  'workflow-blocker': 5,
  prs: 35,
  'failed-preparation': 2,
  'todo-by-human': 66,
  queued: 8,
  stories: 3,
};

export const AllTabsWithCounts: Story = {
  args: {
    activeTab: 'prs',
    counts,
  },
};

export const ZeroCountTabsHidden: Story = {
  args: {
    activeTab: 'prs',
    counts: {
      'workflow-blocker': 0,
      prs: 35,
      'failed-preparation': 0,
      'todo-by-human': 18,
      queued: 0,
      stories: 0,
    },
  },
};

export const ZeroCountActiveTabStaysVisible: Story = {
  args: {
    activeTab: 'failed-preparation',
    counts: {
      'workflow-blocker': 0,
      prs: 35,
      'failed-preparation': 0,
      'todo-by-human': 18,
      queued: 0,
      stories: 0,
    },
  },
};

export const LoadingTabsShowPlaceholderBadge: Story = {
  args: {
    activeTab: 'prs',
    counts: {
      'workflow-blocker': 0,
      prs: 35,
      'failed-preparation': 0,
      'todo-by-human': 0,
      queued: 0,
      stories: 0,
    },
    loadingTabs: ['workflow-blocker', 'failed-preparation', 'todo-by-human'],
  },
};

export const AfterAutoAdvanceToNextTab: Story = {
  args: {
    activeTab: 'failed-preparation',
    counts: {
      'workflow-blocker': 0,
      prs: 0,
      'failed-preparation': 2,
      'todo-by-human': 4,
      queued: 0,
      stories: 0,
    },
    onSelectTab: () => {},
  },
};

export const WithRefreshInfo: Story = {
  args: {
    lastRefreshedAt: Date.parse('2026-06-19T08:42:29.000Z'),
    refreshIntervalMs: 60000,
  },
};

export const CachedSnapshot: Story = {
  args: {
    activeTab: 'prs',
    counts,
    fromCache: true,
  },
};

export const Interactive: Story = {
  render: (args) => {
    const [activeTab, setActiveTab] = useState<ConsoleTabName>('prs');
    return (
      <ConsoleTabList
        {...args}
        activeTab={activeTab}
        counts={counts}
        onSelectTab={setActiveTab}
      />
    );
  },
};

export const WithSettingsButton: Story = {
  args: {
    activeTab: 'prs',
    counts,
    settingsButton: (
      <button
        type="button"
        style={{
          background: 'transparent',
          border: 'none',
          color: '#8b949e',
          cursor: 'pointer',
          fontSize: '1rem',
          padding: '4px 8px',
        }}
        aria-label="Console Settings"
      >
        ⚙
      </button>
    ),
  },
};

export const WithProjectSwitcherClosed: Story = {
  args: {
    activeTab: 'prs',
    counts,
    pjcode: 'acme',
    pjcodes: allPjcodes,
  },
};

const DropdownOpen = (args: ComponentProps<typeof ConsoleTabList>) => {
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const btn = containerRef.current?.querySelector<HTMLButtonElement>(
      '.console-tab-pjname-button',
    );
    btn?.click();
  }, []);
  return (
    <div ref={containerRef}>
      <ConsoleTabList {...args} />
    </div>
  );
};

export const WithProjectSwitcherOpen: Story = {
  args: {
    activeTab: 'prs',
    counts,
    pjcode: 'acme',
    pjcodes: allPjcodes,
  },
  render: (args) => <DropdownOpen {...args} />,
};

export const StoriesBadgeFollowsStatusFilter: Story = {
  args: {
    activeTab: 'stories',
    counts,
    badgeCounts: { ...counts, stories: 1 },
  },
};

export const WithFleetTaskCreateButton: Story = {
  args: {
    activeTab: 'prs',
    counts: {
      'workflow-blocker': 0,
      prs: 35,
      'failed-preparation': 0,
      'todo-by-human': 0,
      queued: 0,
      stories: 0,
    },
    pjcodes: [],
    onFleetTaskCreate: () => {},
  },
};

export const WithProjectUrl: Story = {
  args: {
    activeTab: 'prs',
    counts,
    projectUrl: 'https://github.com/users/HiromiShikata/projects/48',
  },
};

export const WithDisabledProjectInOpenDropdown: Story = {
  args: {
    activeTab: 'prs',
    counts,
    pjcode: 'acme',
    pjcodes: allPjcodes,
    disabledPjcodes: ['gamma'],
  },
  render: (args) => <DropdownOpen {...args} />,
};

export const WithDisabledProjectSelected: Story = {
  args: {
    activeTab: 'prs',
    counts,
    pjcode: 'gamma',
    pjcodes: allPjcodes,
    disabledPjcodes: ['gamma'],
  },
};
