import { Link, useNavigate } from '@tanstack/react-router';
import type { ConsoleVersion } from '../../../../domain/ConsoleVersion';
import {
  PROJECT_TAB_NAMES,
  type ProjectTabName,
} from '../../../../domain/ProjectTab';
import { PROJECT_TAB_URL_SEGMENTS } from '../../../../domain/ProjectTabUrlSegment';
import { Badge } from '../../../../shared/ui/Badge';
import type { RejectedOperationCountState } from '../../../../usecase/rejectedOperationCountState';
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
  rejectedOperationCount: RejectedOperationCountState;
  onSelectVersion: (version: ConsoleVersion) => void;
};

export const ConsoleHeader = ({
  pjcode,
  tabName,
  selectedVersion,
  rejectedOperationCount,
  onSelectVersion,
}: ConsoleHeaderProps) => {
  const navigate = useNavigate();
  return (
    <header className="border-b border-[#30363d] bg-[#161b22] text-[#e6edf3]">
      <div className="flex h-[24.1875px] items-center gap-[12px] overflow-visible px-[8px] py-[4px]">
        <strong className="ml-16 rounded-[4px] px-[4px] py-[2px] text-[0.8125rem] font-semibold leading-none">
          {pjcode}
        </strong>
        <div className="ml-auto flex items-center gap-3">
          <span
            data-testid="rejected-operation-count"
            aria-label={
              rejectedOperationCount.kind === 'unavailable'
                ? 'Rejected operations unavailable'
                : undefined
            }
            role="img"
            className="leading-none"
          >
            <Badge
              className={`h-[16.1875px] ${rejectedOperationCount.kind === 'counted' && rejectedOperationCount.count === 0 ? 'bg-[#30363d]' : ''}`}
            >
              {rejectedOperationCount.kind === 'counted'
                ? rejectedOperationCount.count
                : '?'}
            </Badge>
          </span>
          <ConsoleVersionSelector
            selectedVersion={selectedVersion}
            onSelectVersion={onSelectVersion}
          />
        </div>
      </div>
      <nav
        aria-label="Console tabs"
        className="flex flex-nowrap gap-0 overflow-x-auto px-2"
      >
        {PROJECT_TAB_NAMES.map((name) => (
          <Link
            key={name}
            to="/projects/$pjcode/$tabSegment"
            params={{ pjcode, tabSegment: PROJECT_TAB_URL_SEGMENTS[name] }}
            aria-current={name === tabName ? 'page' : undefined}
            className={`flex h-[39.46875px] shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-[14px] py-[10px] text-[0.8125rem] leading-[1.2] text-[#8b949e] hover:bg-[#21262d] ${name === tabName ? 'border-[#2f81f7] bg-[rgba(47,129,247,0.15)] font-bold text-[#e6edf3]' : 'border-transparent font-medium'}`}
          >
            {TAB_LABELS[name]}
          </Link>
        ))}
        <button
          type="button"
          aria-label="Open max settings"
          className="console-tab-settings-button"
          onClick={() => {
            sessionStorage.setItem(
              'tdpm-settings-return',
              PROJECT_TAB_URL_SEGMENTS[tabName],
            );
            void navigate({
              to: '/projects/$pjcode/settings',
              params: { pjcode },
            });
          }}
        >
          ⚙
        </button>
      </nav>
    </header>
  );
};
