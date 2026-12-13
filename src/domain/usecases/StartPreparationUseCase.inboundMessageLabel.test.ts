import { StartPreparationUseCase } from './StartPreparationUseCase';
import { INBOUND_MESSAGE_TASK_LABEL } from '../services/inboundMessage/inboundTaskLabel';
describe('StartPreparationUseCase inbound-message label exception', () => {
  it('does not exclude a recently-created inbound-message issue', () => {
    const useCase = new StartPreparationUseCase({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const issue = { dependedIssueUrls: [], createdAt: new Date('2026-12-13T00:00:00.000Z'), labels: [INBOUND_MESSAGE_TASK_LABEL], nextActionDate: null, nextActionHour: null, author: 'owner', assignees: ['manager'] } as never;
    expect(useCase.spawnCandidateExclusionReasonOf(issue, null, 'manager', new Date('2026-12-13T00:01:00.000Z'))).not.toBe('recentlyCreated');
  });
});
