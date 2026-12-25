import {
  CONSOLE_VERSIONS,
  type ConsoleVersion,
} from '../../../../domain/ConsoleVersion';

export type ConsoleVersionSelectorProps = {
  selectedVersion: ConsoleVersion;
  onSelectVersion: (version: ConsoleVersion) => void;
};

export const ConsoleVersionSelector = ({
  selectedVersion,
  onSelectVersion,
}: ConsoleVersionSelectorProps) => (
  <label className="flex items-center gap-2 text-[0.6875rem] text-[#8b949e]">
    <span className="sr-only">Console version</span>
    <select
      aria-label="Console version"
      className="h-[calc(1.1375rem+2px)] rounded border border-[#30363d] bg-[#161b22] px-[4px] py-0 text-[0.8125rem] leading-none text-[#e6edf3]"
      value={selectedVersion}
      onChange={(event) =>
        onSelectVersion(event.target.value as ConsoleVersion)
      }
    >
      {CONSOLE_VERSIONS.map((version) => (
        <option key={version} value={version}>
          {version.toUpperCase()}
        </option>
      ))}
    </select>
  </label>
);
