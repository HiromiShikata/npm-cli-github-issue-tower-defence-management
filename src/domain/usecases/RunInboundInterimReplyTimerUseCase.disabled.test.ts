import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import { RunInboundInterimReplyTimerUseCase } from './RunInboundInterimReplyTimerUseCase';

const dueEntry: InboundInterimReplyPending = {
  issueUrl: 'https://github.com/o/r/issues/12',
  threadKey: 'T1',
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso: '2026-12-18T13:00:00Z',
};

describe('RunInboundInterimReplyTimerUseCase without the configured comment template', () => {
  it('does no read, no GitHub write and no state write', async () => {
    const readPending = jest.fn(async () => [dueEntry]);
    const writePending = jest.fn(async () => undefined);
    const upsertPending = jest.fn(async () => undefined);
    const markNoticePosted = jest.fn(async () => undefined);
    const removePending = jest.fn(async () => undefined);
    const readIssueStatus = jest.fn(async () => null);
    const commentOnTask = jest.fn(async () => undefined);
    const stateRepository: InboundInterimReplyStateRepository = {
      readPending,
      writePending,
      upsertPending,
      markNoticePosted,
      removePending,
    };
    const issueStatusRepository: InboundIssueStatusRepository = {
      readIssueStatus,
      updateIssueStatus: jest.fn(async () => undefined),
    };
    const threadAnswerRepository: InboundThreadAnswerRepository = {
      readAnswers: jest.fn(async () => []),
      recordAnswer: jest.fn(async () => undefined),
    };
    const result = await new RunInboundInterimReplyTimerUseCase({
      interimReplyStateRepository: stateRepository,
      threadAnswerRepository,
      issueStatusRepository,
      taskRepository: { commentOnTask },
      dueCommentTemplate: null,
    }).execute({ nowIso: '2026-12-18T14:00:00Z', dryRun: false });
    expect(result).toEqual({
      woken: [],
      removed: [],
      retained: [],
      failed: [],
    });
    expect(readPending).not.toHaveBeenCalled();
    expect(readIssueStatus).not.toHaveBeenCalled();
    expect(commentOnTask).not.toHaveBeenCalled();
    expect(writePending).not.toHaveBeenCalled();
    expect(upsertPending).not.toHaveBeenCalled();
    expect(removePending).not.toHaveBeenCalled();
  });
});
