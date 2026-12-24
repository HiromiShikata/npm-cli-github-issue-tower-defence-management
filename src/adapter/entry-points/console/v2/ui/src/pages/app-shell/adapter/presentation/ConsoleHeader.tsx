import { Link } from '@tanstack/react-router';
import type { ConsoleVersion } from '../../../../domain/ConsoleVersion';
import {
  PROJECT_TAB_NAMES,
  type ProjectTabName,
} from '../../../../domain/ProjectTab';
import { PROJECT_TAB_URL_SEGMENTS } from '../../../../domain/ProjectTabUrlSegment';
import { Badge } from '../../../../shared/ui/Badge';
import { ConsoleVersionSelector } from './ConsoleVersionSelector';

const TAB_LABELS: Record<ProjectTabName, string> = {
  TodoByHuman: 'Todo by human',
  AwaitingOwner: 'Awaiting Owner',
  FailedPreparation: 'Failed Preparation',
  WorkflowBlocker: 'Workflow Blocker',
  Queued: 'Queued',
  Stories: 'Stories',
};
export type ConsoleHeaderProps = {
  pjcode: string;
  tabName: ProjectTabName;
  selectedVersion: ConsoleVersion;
  rejectedOperationCount: number;
  onSelectVersion: (version: ConsoleVersion) => void;
};

export const ConsoleHeader = ({
  pjcode,
  tabName,
  selectedVersion,
  rejectedOperationCount,
  onSelectVersion,
}: ConsoleHeaderProps) => (
  <header className="border-b border-[#30363d] bg-[#161b22] text-[#e6edf3]">
    <div className="flex min-h-9 items-center gap-3 px-2 py-1">
      <strong className="ml-16 text-[0.8125rem] font-semibold leading-none">
        {pjcode}
      </strong>
      <span data-testid="rejected-operation-count">
        <Badge>{rejectedOperationCount}</Badge>
      </span>
      <ConsoleVersionSelector
        selectedVersion={selectedVersion}
        onSelectVersion={onSelectVersion}
      />
    </div>
    <nav aria-label="Console tabs" className="flex gap-0 px-2">
      {PROJECT_TAB_NAMES.map((name) => (
        <Link
          key={name}
          to="/projects/$pjcode/$tabSegment"
          params={{ pjcode, tabSegment: PROJECT_TAB_URL_SEGMENTS[name] }}
          aria-current={name === tabName ? 'page' : undefined}
          className={`flex items-center gap-1.5 border-b-2 px-[14px] py-[10px] text-[0.8125rem] leading-[1.2] text-[#8b949e] hover:bg-[#21262d] ${name === tabName ? 'border-[#2f81f7] bg-[rgba(47,129,247,0.15)] font-bold text-[#e6edf3]' : 'border-transparent font-medium'}`}
        >
          {TAB_LABELS[name]}
          <Badge>0</Badge>
        </Link>
      ))}
    </nav>
  </header>
);
