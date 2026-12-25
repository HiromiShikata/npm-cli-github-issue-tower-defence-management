import type { ChangeEvent } from 'react';
import type { ConsoleVersion } from '../../lib/consoleVersionPreference';

const consoleVersions: ConsoleVersion[] = ['v1', 'v2'];

export type ConsoleVersionSelectorProps = {
  selectedVersion: ConsoleVersion;
  onSelectVersion: (version: ConsoleVersion) => void;
};

export const ConsoleVersionSelector = ({
  selectedVersion,
  onSelectVersion,
}: ConsoleVersionSelectorProps) => {
  const handleChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const value = event.target.value;
    if (!consoleVersions.includes(value as ConsoleVersion)) {
      throw new Error(`Unsupported console version: ${value}`);
    }
    onSelectVersion(value as ConsoleVersion);
  };

  return (
    <label className="console-version-selector">
      <span className="sr-only">Console version</span>
      <select
        aria-label="Console version"
        value={selectedVersion}
        onChange={handleChange}
      >
        <option value="v1">V1</option>
        <option value="v2">V2</option>
      </select>
    </label>
  );
};
