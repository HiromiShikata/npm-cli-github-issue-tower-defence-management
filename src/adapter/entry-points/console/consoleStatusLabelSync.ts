import { PREPARATION_STATUS_NAME } from '../../../domain/entities/WorkflowStatus';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { UpdateIssueStatusByLabelUseCase } from '../../../domain/usecases/UpdateIssueStatusByLabelUseCase';
import { extractProjectOwner } from './consoleGithubTokenResolver';
import type { ConsoleOperationContext } from './consoleOperationApi';

export type ConsoleStatusLabelSyncIssueRepository = Pick<
  IssueRepository,
  'getAllIssues' | 'updateStatus' | 'removeLabel'
>;

export type ConsoleStatusLabelSyncContext = {
  resolveProject: ConsoleOperationContext['resolveProject'];
  resolveIssueRepository: (
    issueOrPullRequestUrl: string,
  ) => ConsoleStatusLabelSyncIssueRepository;
};

export const syncStatusLabelsOfProject = async (
  context: ConsoleStatusLabelSyncContext,
  pjcode: string,
): Promise<void> => {
  const binding = await context.resolveProject(pjcode);
  if (binding === null) {
    return;
  }
  const projectOwner = extractProjectOwner(binding.project.url);
  if (projectOwner === null) {
    throw new Error(
      `cannot determine project owner from project URL ${binding.project.url}`,
    );
  }
  const issueRepository = context.resolveIssueRepository(
    `https://github.com/${projectOwner}/${projectOwner}/issues/0`,
  );
  const { issues, project } = await issueRepository.getAllIssues(
    binding.project.id,
    { refresh: true },
  );
  const issuesNotOwnedByDispatch = issues.filter(
    (issue) => issue.status !== PREPARATION_STATUS_NAME,
  );
  await new UpdateIssueStatusByLabelUseCase(issueRepository).run({
    project,
    issues: issuesNotOwnedByDispatch,
  });
};

export const startConsoleStatusLabelSync = (input: {
  intervalMs: number;
  listTargets: () => Promise<readonly string[]>;
  runForTarget: (target: string) => Promise<void>;
  onError: (target: string, error: unknown) => void;
}): (() => void) => {
  let stopped = false;
  const targetsInFlight = new Set<string>();

  const runTarget = async (target: string): Promise<void> => {
    try {
      await input.runForTarget(target);
    } catch (error) {
      input.onError(target, error);
    } finally {
      targetsInFlight.delete(target);
    }
  };

  const tick = async (): Promise<void> => {
    let targets: readonly string[];
    try {
      targets = await input.listTargets();
    } catch (error) {
      input.onError('', error);
      return;
    }
    if (stopped) {
      return;
    }
    for (const target of targets) {
      if (targetsInFlight.has(target)) {
        continue;
      }
      targetsInFlight.add(target);
      void runTarget(target);
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, input.intervalMs);
  timer.unref();
  void tick();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
};
