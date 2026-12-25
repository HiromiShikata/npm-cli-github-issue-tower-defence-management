import { useState } from 'react';
import type { ConsoleVersion } from '../../lib/consoleVersionPreference';

const CONSOLE_VERSIONS: ConsoleVersion[] = ['v1', 'v2'];

export type ConsoleVersionSelectorProps = {
  selectedVersion: ConsoleVersion;
  onSelectVersion: (version: ConsoleVersion) => void;
};

export const ConsoleVersionSelector = ({
  selectedVersion,
  onSelectVersion,
}: ConsoleVersionSelectorProps) => {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="console-version-selector">
      <button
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
      {isOpen && (
        <div
          className="console-version-selector-menu"
          role="menu"
          aria-label="Console version"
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
        </div>
      )}
    </div>
  );
};
