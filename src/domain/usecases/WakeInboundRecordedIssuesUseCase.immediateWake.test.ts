import { WakeInboundRecordedIssuesUseCase } from './WakeInboundRecordedIssuesUseCase';
import type { InboundWakePending } from '../entities/inboundMessage/InboundTriageRecord';

const issueUrl = 'https://github.com/example-org/example-tasks/issues/39722';
const projectUrl = 'https://github.com/orgs/example/projects/1';

const useCaseWith = (input: {
  pending: InboundWakePending[];
  status: string;
  isWokenForMessage?: (issueUrl: string, messageId: string) => Promise<boolean>;
}) => {
  const wakeState = {
    readPending: jest.fn(async () => input.pending),
    updatePending: jest.fn(async () => undefined),
    writePending: jest.fn(async () => undefined),
  };
  const issueRepository = {
    getAllIssues: jest.fn(async () => ({
      issues: [
        {
          url: issueUrl,
          status: input.status,
          isClosed: false,
          isPr: false,
          nextActionHour: null,
          nextActionDate: null,
        },
      ],
    })),
    updateStatus: jest.fn(async () => undefined),
    clearProjectField: jest.fn(async () => undefined),
  };
  // Held as a variable so the extra dependency is not an object-literal excess property.
  const dependencies = {
    wakeStateRepository: wakeState,
    projectRepository: {
      findProjectIdByUrl: jest.fn(async () => 'P1'),
      getProject: jest.fn(async () => ({
        id: 'P1',
        status: {
          statuses: [{ id: 'awaiting', name: 'Awaiting Workspace' }],
        },
        nextActionHour: null,
        nextActionDate: null,
      })),
    },
    issueRepository,
    issueCommentRepository: {
      getCommentsFromIssue: jest.fn(async () => []),
    },
    isWokenForMessage: input.isWokenForMessage,
  };
  return {
    wakeState,
    issueRepository,
    useCase: new WakeInboundRecordedIssuesUseCase(dependencies),
  };
};

// The times below are the ones of the incident on 2026-12-31 (UTC), with fictional
// identifiers. The immediate move (21:17:30) is recorded in the wake claim log, the
// reservation is written at 21:19:43, the agent's report at 21:49:40 does not quote
// the sent time, and the hourly run at 22:01:54 finds the reservation due.
const incidentPending = (messageId: string): InboundWakePending => ({
  issueUrl,
  recordedAtIso: '2026-12-31T21:19:43.430Z',
  reason: 'threadMatchedWoken',
  messageSource: {
    channel: 'gmail',
    messageId,
    sentAtIso: '2026-12-31T21:16:52.000Z',
  },
});

describe('WakeInboundRecordedIssuesUseCase after an immediate move for the same message', () => {
  it('does not move the issue again for a reservation of a message already moved immediately', async () => {
    const { useCase, issueRepository, wakeState } = useCaseWith({
      pending: [incidentPending('msg-1')],
      status: 'Awaiting Owner',
      isWokenForMessage: async (url, messageId) =>
        url === issueUrl && messageId === 'msg-1',
    });

    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-31T22:01:54.000Z',
      dryRun: false,
    });

    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(result.woken).toEqual([]);
    expect(result.skipped).toEqual([
      { issueUrl, reason: 'alreadyWokenForMessage' },
    ]);
    expect(wakeState.updatePending).toHaveBeenCalledWith({
      remove: [incidentPending('msg-1')],
      replace: [],
    });
  });

  it('still moves the issue for a reservation of a message that was not moved immediately', async () => {
    const { useCase, issueRepository } = useCaseWith({
      pending: [incidentPending('msg-1')],
      status: 'Awaiting Owner',
      isWokenForMessage: async () => false,
    });

    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-31T22:01:54.000Z',
      dryRun: false,
    });

    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(result.woken.map((entry) => entry.issueUrl)).toEqual([issueUrl]);
  });

  it('moves the issue for another message that was not moved immediately, when the issue also holds an already moved one', async () => {
    const { useCase, issueRepository } = useCaseWith({
      pending: [incidentPending('msg-1'), incidentPending('msg-2')],
      status: 'Awaiting Owner',
      isWokenForMessage: async (url, messageId) =>
        url === issueUrl && messageId === 'msg-1',
    });

    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-31T22:01:54.000Z',
      dryRun: false,
    });

    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(result.woken.map((entry) => entry.issueUrl)).toEqual([issueUrl]);
  });
});
