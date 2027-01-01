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
    useState(heldIndicator !== undefined);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const previousPjcodeRef = useRef(pjcode);
  const topBarRef = useRef<HTMLDivElement>(null);
  useConsoleHeldSlotAvailableWidth(topBarRef, heldIndicator !== undefined);
  const bottomBarRef = useRef<HTMLDivElement>(null);
  const heldSlot =
    heldIndicator === undefined ? null : (
      <div className="console-tab-held-slot">{heldIndicator}</div>
    );

  useLayoutEffect(() => {
    if (versionSelector === undefined) return undefined;
    const measurePlacement = () => {
      if (heldIndicator !== undefined || topBarRef.current === null) {
        setIsVersionSelectorInBottomRow(true);
        return;
      }
      const topBar = topBarRef.current;
      const selector = (
        isVersionSelectorInBottomRow ? bottomBarRef.current : topBar
      )?.querySelector<HTMLElement>('.console-tab-version-selector');
      if (selector === null || selector === undefined) return;
      const topStyle = getComputedStyle(topBar);
      const gap = Number.parseFloat(topStyle.columnGap);
      const padding =
        Number.parseFloat(topStyle.paddingLeft) +
        Number.parseFloat(topStyle.paddingRight);
      const children = [...topBar.children].filter(
        (child) =>
          !child.classList.contains('console-tab-version-selector') &&
          !child.classList.contains('console-tab-held-slot'),
      ) as HTMLElement[];
      const originalStyles = children.map((child) =>
        child.getAttribute('style'),
      );
      children.forEach((child) => {
        child.style.flex = '0 0 auto';
        child.style.minWidth = 'max-content';
        child.style.width = 'max-content';
        child.style.maxWidth = 'none';
        child.style.overflow = 'visible';
        child.style.textOverflow = 'clip';
        child.style.whiteSpace = 'nowrap';
      });
      const naturalWidths = children.map(
        (child) => child.getBoundingClientRect().width,
      );
      children.forEach((child, index) => {
        const originalStyle = originalStyles[index];
        if (originalStyle === null) child.removeAttribute('style');
        else child.setAttribute('style', originalStyle);
      });
      const mainWidth =
        padding +
        naturalWidths.reduce((total, width) => total + width, 0) +
        Math.max(0, naturalWidths.length - 1) * gap;
      const selectorWidth = selector.getBoundingClientRect().width;
      const selectorFits =
        mainWidth + selectorWidth + (naturalWidths.length > 0 ? gap : 0) <=
        topBar.clientWidth;
      setIsVersionSelectorInBottomRow(!selectorFits);
    };
    measurePlacement();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measurePlacement);
    if (topBarRef.current !== null) observer.observe(topBarRef.current);
    if (bottomBarRef.current !== null) observer.observe(bottomBarRef.current);
    return () => observer.disconnect();
  }, [heldIndicator, isVersionSelectorInBottomRow, versionSelector]);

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
          <div className="console-tab-version-selector">{versionSelector}</div>
        )}
      </div>
      <div className="console-tabbar-bottom" ref={bottomBarRef}>
        <div className="console-tab-scroll">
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
          <div className="console-tab-version-selector">{versionSelector}</div>
        )}
      </div>
    </nav>
  );
};
