import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ConsoleVersion } from '../../lib/consoleVersionPreference';

const CONSOLE_VERSIONS: ConsoleVersion[] = ['v1', 'v2'];

export type ConsoleVersionSelectorProps = {
  selectedVersion: ConsoleVersion;
  onSelectVersion: (version: ConsoleVersion) => void;
};

type ConsoleVersionSelectorMenuPosition = {
  top: number;
  right: number;
};

export const ConsoleVersionSelector = ({
  selectedVersion,
  onSelectVersion,
}: ConsoleVersionSelectorProps) => {
  const [isOpen, setIsOpen] = useState(false);
  const [menuPosition, setMenuPosition] =
    useState<ConsoleVersionSelectorMenuPosition | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen || buttonRef.current === null) return undefined;
    const buttonBox = buttonRef.current.getBoundingClientRect();
    setMenuPosition({
      top: buttonBox.bottom + 4,
      right: window.innerWidth - buttonBox.right,
    });
    return undefined;
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [isOpen]);

  return (
    <div className="console-version-selector">
      <button
        ref={buttonRef}
        className="console-version-selector-button"
        type="button"
        aria-label="Console version"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((open) => !open)}
      >
        {selectedVersion.toUpperCase()}
        <span className="console-version-selector-chevron" aria-hidden="true" />
      </button>
      {isOpen &&
        menuPosition !== null &&
        createPortal(
          <div
            className="console-version-selector-menu"
            role="menu"
            aria-label="Console version"
            style={{
              top: menuPosition.top,
              right: menuPosition.right,
            }}
          >
            {CONSOLE_VERSIONS.map((version) => (
              <button
                className="console-version-selector-menu-item"
                key={version}
                type="button"
                role="menuitemradio"
                aria-checked={version === selectedVersion}
                onClick={() => {
                  onSelectVersion(version);
                  setIsOpen(false);
                }}
              >
                {version.toUpperCase()}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
};
