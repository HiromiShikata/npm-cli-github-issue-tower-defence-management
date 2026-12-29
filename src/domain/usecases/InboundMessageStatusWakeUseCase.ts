import { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { Project } from '../entities/Project';
import { AWAITING_WORKSPACE_STATUS_NAME } from '../entities/WorkflowStatus';
import {
  InboundStatusWakeSkipReason,
  inboundStatusWakeDecisionOf,
  PersonToUsJudgement,
} from '../services/inboundMessage/inboundStatusWakeTrigger';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { agentCommentWakeTargetStatusNamesOf } from './IssueAgentCommentWakeUseCase';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';

export type InboundMessageStatusWakeResult =
  | { kind: 'woken' }
  | { kind: 'skipped'; reason: InboundStatusWakeSkipReason | 'issueNotFound' };

export class InboundMessageStatusWakeUseCase {
  constructor(
    readonly dependencies: {
      issueRepository: Pick<
        IssueRepository,
        | 'getIssueByUrl'
        | 'updateStatus'
        | 'clearProjectField'
        | 'removeIssueFromProjectCache'
      >;
      projectOf: () => Promise<Project>;
      ownerSenderIds: readonly string[];
      ownMailboxDomains: readonly string[];
    },
  ) {}

  run = async (params: {
    issueUrl: string;
    message: InboundMessage;
    personToUs: PersonToUsJudgement;
  }): Promise<InboundMessageStatusWakeResult> => {
    const { issueRepository, ownerSenderIds, ownMailboxDomains } =
      this.dependencies;
    const project = await this.dependencies.projectOf();
    const issue = await issueRepository.getIssueByUrl(params.issueUrl);
    if (issue === null) return { kind: 'skipped', reason: 'issueNotFound' };
    const decision = inboundStatusWakeDecisionOf({
      issue,
      targetStatusNames: agentCommentWakeTargetStatusNamesOf(project),
      message: params.message,
      ownerSenderIds,
      ownMailboxDomains,
      personToUs: params.personToUs,
    });
    if (decision.kind === 'skip')
      return { kind: 'skipped', reason: decision.reason };

    const awaitingWorkspace = project.status.statuses.find(
      (statusOption) => statusOption.name === AWAITING_WORKSPACE_STATUS_NAME,
    );
    if (awaitingWorkspace === undefined)
      throw new Error(
        `InboundMessageStatusWakeUseCase: status option '${AWAITING_WORKSPACE_STATUS_NAME}' not found in project ${project.url}`,
      );
    if (issue.nextActionDate !== null && project.nextActionDate !== null)
      await issueRepository.clearProjectField(
        project,
        project.nextActionDate.fieldId,
        issue,
      );
    if (issue.nextActionHour !== null && project.nextActionHour !== null)
      await issueRepository.clearProjectField(
        project,
        project.nextActionHour.fieldId,
        issue,
      );
    try {
      await issueRepository.updateStatus(project, issue, awaitingWorkspace.id);
    } catch (error) {
      if (error instanceof StaleProjectItemError)
        return { kind: 'skipped', reason: 'statusNotTarget' };
      throw error;
    }
    return { kind: 'woken' };
  };
}
