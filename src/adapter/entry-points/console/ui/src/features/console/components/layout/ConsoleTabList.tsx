import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { formatRefreshInterval } from '../../logic/relativeTime';
import { CONSOLE_TABS, type ConsoleTabName } from '../../logic/types';
import { ConsoleSnapshotAge } from '../common/ConsoleSnapshotAge';
import { useConsoleHeldSlotAvailableWidth } from './useConsoleHeldSlotAvailableWidth';

export type ConsoleTabBarProps = {
  activeTab: ConsoleTabName;
  counts: Record<ConsoleTabName, number>;
  badgeCounts?: Record<ConsoleTabName, number>;
  loadingTabs?: ConsoleTabName[];
  pjcode: string | null;
  pjcodes: string[];
  disabledPjcodes: string[];
  projectErrors?: Record<string, string>;
  generatedAt: string | null;
  fromCache: boolean;
  lastRefreshedAt?: number | null;
  refreshIntervalMs?: number | null;
  tabHref: (tab: ConsoleTabName) => string;
  onSelectTab: (tab: ConsoleTabName) => void;
  onSelectProject: (pjcode: string) => void;
  settingsButton?: ReactNode;
  heldIndicator?: ReactNode;
  versionSelector?: ReactNode;
  projectUrl?: string | null;
  onFleetTaskCreate?: (() => void) | null;
  now?: number;
};

export const ConsoleTabList = ({
  activeTab,
  counts,
  badgeCounts = counts,
  loadingTabs = [],
  pjcode,
  pjcodes,
  disabledPjcodes,
  projectErrors = {},
  generatedAt,
  fromCache,
  lastRefreshedAt = null,
  refreshIntervalMs = null,
  tabHref,
  onSelectTab,
  onSelectProject,
  settingsButton,
  heldIndicator,
  versionSelector,
  projectUrl = null,
  onFleetTaskCreate = null,
  now,
}: ConsoleTabBarProps) => {
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [dropdownPos, setDropdownPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const [isVersionSelectorInBottomRow, setIsVersionSelectorInBottomRow] =
    useState(false);
  const [versionSelectorPosition, setVersionSelectorPosition] = useState<{
    right: number;
    top: number;
  } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const previousPjcodeRef = useRef(pjcode);
  const topBarRef = useRef<HTMLDivElement>(null);
  const hasHeldIndicator = heldIndicator !== undefined;
  const hasVersionSelector = versionSelector !== undefined;
  useConsoleHeldSlotAvailableWidth(topBarRef, hasHeldIndicator);
  const heldSlot =
    heldIndicator === undefined ? null : (
      <div className="console-tab-held-slot">{heldIndicator}</div>
    );

  useLayoutEffect(() => {
    if (!hasVersionSelector) return undefined;
    const measurePlacement = () => {
      if (topBarRef.current === null) return;
      const topBar = topBarRef.current;
      const selector = topBar.parentElement?.querySelector<HTMLElement>(
        '.console-tab-version-selector',
      );
      if (selector === null || selector === undefined) return;
      const topStyle = getComputedStyle(topBar);
      const gap = Number.parseFloat(topStyle.columnGap);
      const paddingRight = Number.parseFloat(topStyle.paddingRight);
      const heldSlot = hasHeldIndicator
        ? topBar.querySelector<HTMLElement>('.console-tab-held-slot')
        : null;
      const rightLimit =
        heldSlot === null
          ? topBar.getBoundingClientRect().right - paddingRight
          : heldSlot.getBoundingClientRect().left - gap;
      const contentRight = Math.max(
        topBar.getBoundingClientRect().left,
        ...[...topBar.children]
          .filter(
            (child) =>
              !child.classList.contains('console-tab-version-selector') &&
              !child.classList.contains('console-tab-held-slot'),
          )
          .map((child) => child.getBoundingClientRect().right),
      );
      const selectorFits =
        topBar.scrollWidth <= topBar.clientWidth &&
        contentRight + gap + selector.getBoundingClientRect().width <=
          rightLimit;
      setIsVersionSelectorInBottomRow((previous) => {
        const next = !selectorFits;
        return previous === next ? previous : next;
      });
      if (selectorFits) {
        const nextPosition = {
          right: topBar.getBoundingClientRect().right - rightLimit,
          top:
            topBar.offsetTop +
            (topBar.offsetHeight - selector.getBoundingClientRect().height) / 2,
        };
        setVersionSelectorPosition((previous) =>
          previous?.right === nextPosition.right &&
          previous.top === nextPosition.top
            ? previous
            : nextPosition,
        );
      } else {
        setVersionSelectorPosition(null);
      }
    };
    measurePlacement();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measurePlacement);
    if (observer !== null && topBarRef.current !== null) {
      observer.observe(topBarRef.current);
    }
    const mutationObserver = new MutationObserver(measurePlacement);
    if (topBarRef.current !== null) {
      mutationObserver.observe(topBarRef.current, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
    return () => {
      observer?.disconnect();
      mutationObserver.disconnect();
    };
  }, [hasHeldIndicator, hasVersionSelector]);

  useEffect(() => {
    if (!isDropdownOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(event.target as Node)
      ) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isDropdownOpen]);

  useEffect(() => {
    if (previousPjcodeRef.current === pjcode) return;
    previousPjcodeRef.current = pjcode;
    setIsDropdownOpen(false);
    setDropdownPos(null);
  }, [pjcode]);

  const handleButtonClick = () => {
    if (!isDropdownOpen && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      setDropdownPos({
        top: rect.bottom + 4,
        left: rect.left,
      });
    }
    setIsDropdownOpen((prev) => !prev);
  };

  return (
    <nav aria-label="Console tabs" className="console-tabbar">
      <div className="console-tabbar-top" ref={topBarRef}>
        {pjcode !== null && (
          <div className="console-tab-pjname">
            <button
              ref={buttonRef}
              type="button"
              className="console-tab-pjname-button"
              aria-expanded={isDropdownOpen}
              aria-haspopup="menu"
              data-disabled={
                disabledPjcodes.includes(pjcode) ? 'true' : undefined
              }
              onClick={handleButtonClick}
            >
              {pjcode}
              {disabledPjcodes.includes(pjcode) && (
                <span className="console-tab-pjname-disabled-label">
                  disabled
                </span>
              )}
              {projectErrors[pjcode] !== undefined && (
                <span title="Project error">⚠</span>
              )}
              <span className="console-tab-pjname-arrow" aria-hidden="true">
                ▾
              </span>
            </button>
            {isDropdownOpen &&
              dropdownPos !== null &&
              createPortal(
                <div
                  ref={dropdownRef}
                  role="menu"
                  className="console-tab-pjname-dropdown"
                  aria-label="Select project"
                  style={{
                    position: 'fixed',
                    top: dropdownPos.top,
                    left: dropdownPos.left,
                  }}
                >
                  {pjcodes.map((code) => (
                    <button
                      key={code}
                      type="button"
                      role="menuitem"
                      className="console-tab-pjname-option"
                      data-active={code === pjcode ? 'true' : undefined}
                      data-disabled={
                        disabledPjcodes.includes(code) ? 'true' : undefined
                      }
                      onClick={() => {
                        onSelectProject(code);
                        setIsDropdownOpen(false);
                      }}
                    >
                      {code}
                      {disabledPjcodes.includes(code) && (
                        <span className="console-tab-pjname-disabled-label">
                          disabled
                        </span>
                      )}
                      {projectErrors[code] !== undefined && (
                        <span title="Project error">⚠</span>
                      )}
                    </button>
                  ))}
                </div>,
                document.body,
              )}
          </div>
        )}
        {projectUrl !== null && (
          <a
            href={projectUrl}
            target="_blank"
            rel="noreferrer"
            className="console-tab-project-link"
            aria-label="Open GitHub project"
          >
            ↗
          </a>
        )}
        {settingsButton !== undefined && (
          <span className="console-tab-settings">{settingsButton}</span>
        )}
        {onFleetTaskCreate !== null && onFleetTaskCreate !== undefined && (
          <button
            type="button"
            className="console-tab-fleet-task-create-link"
            aria-label="Create fleet task"
            onClick={onFleetTaskCreate}
          >
            ⊕
          </button>
        )}
        {generatedAt !== null && (
          <span
            className="console-tab-geninfo"
            data-from-cache={fromCache ? 'true' : undefined}
            title={generatedAt}
          >
            {fromCache ? '(cached) ' : ''}snapshot:{' '}
            <ConsoleSnapshotAge iso={generatedAt} now={now} />
          </span>
        )}
        {lastRefreshedAt !== null && (
          <span
            className="console-tab-geninfo console-tab-refreshinfo"
            title={new Date(lastRefreshedAt).toISOString()}
          >
            ↻{' '}
            <ConsoleSnapshotAge
              iso={new Date(lastRefreshedAt).toISOString()}
              now={now}
            />
            {refreshIntervalMs !== null
              ? ` · ${formatRefreshInterval(refreshIntervalMs)}`
              : ''}
          </span>
        )}
        {heldSlot}
        {versionSelector !== undefined && !isVersionSelectorInBottomRow && (
          <div
            className="console-tab-version-selector"
            style={
              versionSelectorPosition === null
                ? undefined
                : {
                    right: `${versionSelectorPosition.right}px`,
                    top: `${versionSelectorPosition.top}px`,
                  }
            }
          >
            {versionSelector}
          </div>
        )}
      </div>
      <div
        className="console-tabbar-tabrow"
        data-version-selector={
          isVersionSelectorInBottomRow ? 'present' : undefined
        }
      >
        <div className="console-tabbar-bottom">
          {CONSOLE_TABS.filter((tab) => {
            const count = counts[tab.name] ?? 0;
            return (
              count > 0 ||
              tab.name === activeTab ||
              loadingTabs.includes(tab.name)
            );
          }).map((tab) => {
            const count = badgeCounts[tab.name] ?? 0;
            const isActive = tab.name === activeTab;
            const isLoading = loadingTabs.includes(tab.name);
            return (
              <a
                key={tab.name}
                href={tabHref(tab.name)}
                className="console-tab"
                data-active={isActive ? 'true' : undefined}
                aria-current={isActive ? 'page' : undefined}
                aria-busy={isLoading ? 'true' : undefined}
                onClick={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  ) {
                    return;
                  }
                  event.preventDefault();
                  onSelectTab(tab.name);
                }}
              >
                <span className="console-tab-label">{tab.label}</span>
                <span
                  className="console-tab-badge"
                  data-zero={count === 0 ? 'true' : undefined}
                >
                  {isLoading && count === 0 ? '…' : count}
                </span>
              </a>
            );
          })}
        </div>
        {versionSelector !== undefined && isVersionSelectorInBottomRow && (
          <div className="console-tab-version-slot">
            <div className="console-tab-version-selector">
              {versionSelector}
            </div>
          </div>
        )}
      </div>
    </nav>
  );
};
