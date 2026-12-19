import { parseInboundIngestConfig } from './inboundIngestConfigParse';
import { parseInboundTriageOutput, type InboundTriageBatchItem } from './inboundTriage';
import { inboundTriageRecordsOf, inboundWakePendingOf } from './inboundRecordsOf';
import { buildInboundOpusCheckPrompt } from './inboundOpusCheck';
import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundMessageOutcome } from '../../usecases/ProcessInboundMessagesUseCase';

const batch = (): InboundTriageBatchItem[] => [{
  message: {
    messageId: 'm1', channel: 'gmail', conversationId: 't1', senderAddress: 'sender@example.com',
    sentAtIso: '2026-12-13T00:00:00Z', subject: 'subject', body: 'body', labelIds: [],
    isSentByMailbox: false, senderDisplayName: null,
  }, candidates: [],
}];
const raw = (origin: unknown): string => JSON.stringify({ judgements: [{ messageId: 'm1', category: 'ignore', origin }] });
const project = {
  projectCode: 'example', taskRepository: 'example-owner/example-tasks', criteriaFilePath: '/criteria',
  skipLabelIds: [], newTaskLabelNames: ['inbound-message'], newTaskLabelRules: [], maxNewTasksPer10Minutes: 5,
};

describe('automated notice batching acceptance', () => {
  it.each([
    { name: 'person', origin: 'person' }, { name: 'automated', origin: 'automated' },
  ])('keeps required $name origin', ({ origin }) => {
    const result = (parseInboundTriageOutput as unknown as (rawText: string, items: InboundTriageBatchItem[], options: { originRequired: boolean }) => { judgements: unknown[]; unjudgedMessageIds: string[] })(raw(origin), batch(), { originRequired: true });
    expect(result.judgements).toEqual([{ messageId: 'm1', category: 'ignore', origin }]);
    expect(result.unjudgedMessageIds).toEqual([]);
  });

  it.each([
    { name: 'missing', origin: undefined }, { name: 'invalid', origin: 'robot' },
    { name: 'wrong key', origin: { value: 'automated' } },
  ])('leaves $name origin unjudged when required', ({ origin }) => {
    const result = (parseInboundTriageOutput as unknown as (rawText: string, items: InboundTriageBatchItem[], options: { originRequired: boolean }) => { judgements: unknown[]; unjudgedMessageIds: string[] })(raw(origin), batch(), { originRequired: true });
    expect(result.judgements).toEqual([]);
    expect(result.unjudgedMessageIds).toEqual(['m1']);
  });

  it('does not copy origin when origin is not required', () => {
    expect(parseInboundTriageOutput(raw('automated'), batch())).toEqual({
      judgements: [{ messageId: 'm1', category: 'ignore' }], unjudgedMessageIds: [],
    });
  });

  it('adds origin to the enabled prompt without changing the disabled prompt', () => {
    const input = { criteriaText: 'criteria', items: batch() };
    const disabled = require('./inboundTriage').buildInboundTriagePrompt(input);
    const enabled = require('./inboundTriage').buildInboundTriagePrompt({ ...input, originEnabled: true });
    expect(enabled).not.toBe(disabled);
    expect(enabled).toContain('origin');
    expect(enabled.match(/messageId: m1/g)).toHaveLength(1);
  });

  it('creates notice batch title and window helpers', () => {
    const module = require('./inboundNoticeBatchIssue');
    const start = module.inboundNoticeBatchHourStartOf(new Date('2026-12-13T12:34:56.789Z'));
    expect(start.toISOString()).toBe('2026-12-13T12:00:00.000Z');
    expect(module.inboundNoticeBatchTitleOf(start)).toBe('自動の通知の確認 2026-12-13 12:00 UTC');
    expect(module.inboundNoticeBatchWindowEndOf('自動の通知の確認 2026-12-13 12:00 UTC').toISOString()).toBe('2026-12-13T13:00:00.000Z');
  });

  it.each([
    'not a batch title', '自動の通知の確認 2026-12-13 2:00 UTC', '別の通知の確認 2026-12-13 12:00 UTC',
  ])('rejects non-matching batch title %s', (title) => {
    expect(require('./inboundNoticeBatchIssue').inboundNoticeBatchWindowEndOf(title)).toBeNull();
  });

  it('provides a batch body with the goal heading', () => {
    expect(require('./inboundNoticeBatchIssue').inboundNoticeBatchBodyOf).toContain('## ゴール');
  });

  it.each([
    { name: 'absent', value: undefined, expected: false }, { name: 'true', value: true, expected: true }, { name: 'false', value: false, expected: false },
  ])('parses automated notice flag $name', ({ value, expected }) => {
    const rawConfig = { stateFilePath: '/state', triage: { model: 'haiku' }, projects: [{ ...project, ...(value === undefined ? {} : { automatedNoticeBatchEnabled: value }) }] };
    const parsed = parseInboundIngestConfig(rawConfig).projects[0];
    expect((parsed as unknown as Record<string, unknown>).automatedNoticeBatchEnabled === true).toBe(expected);
    if (value === undefined) expect(parsed).not.toHaveProperty('automatedNoticeBatchEnabled');
  });

  it('rejects a non-boolean automated notice flag', () => {
    expect(() => parseInboundIngestConfig({ stateFilePath: '/state', triage: { model: 'haiku' }, projects: [{ ...project, automatedNoticeBatchEnabled: 'yes' }] })).toThrow();
  });

  it('maps and does not wake a recorded notice batch outcome', () => {
    const message: InboundMessage = batch()[0].message;
    const issueUrl = 'https://github.com/example-owner/example-tasks/issues/2';
    const outcome = { messageKey: 'gmail:m1', outcome: 'recordedToNoticeBatch', issueUrl } as unknown as InboundMessageOutcome;
    expect(inboundTriageRecordsOf({ outcomes: [outcome], messages: [message], recordedAtIso: '2026-12-13T01:00:00.000Z' })).toEqual([{ recordedAtIso: '2026-12-13T01:00:00.000Z', category: 'action', issueUrl, noticeBatch: true, message }]);
    expect(inboundWakePendingOf({ outcomes: [outcome], recordedAtIso: '2026-12-13T01:00:00.000Z' })).toEqual([]);
  });

  it('adds the Opus routing note only to notice batch records', () => {
    const message = batch()[0].message;
    const common = { rulesText: 'rules', criteriaText: 'criteria' };
    const normal = { recordedAtIso: '2026-12-13T00:00:00Z', category: 'action' as const, issueUrl: null, message };
    const batched = { ...normal, noticeBatch: true };
    const normalPrompt = buildInboundOpusCheckPrompt({ ...common, records: [normal] });
    const batchPrompt = buildInboundOpusCheckPrompt({ ...common, records: [batched] });
    expect(batchPrompt).toContain(require('./inboundOpusCheck').INBOUND_NOTICE_BATCH_OPUS_NOTE);
    expect(normalPrompt).not.toContain(require('./inboundOpusCheck').INBOUND_NOTICE_BATCH_OPUS_NOTE);
  });
});

describe('automated notice batch routing', () => {
  it('records an automated new task judgement in the hourly batch', async () => {
    const { ProcessInboundMessagesUseCase } = require('../../usecases/ProcessInboundMessagesUseCase');
    const message = batch()[0].message;
    const findTaskByExactTitleUpdatedSince = jest.fn(async () => null);
    const createTask = jest.fn(async () => ({ issueUrl: 'https://github.com/example-owner/example-tasks/issues/9', title: 'batch' }));
    const commentOnTask = jest.fn(async () => undefined);
    const useCase = new ProcessInboundMessagesUseCase({
      triageRepository: { runTriage: jest.fn(async () => ({ rawText: JSON.stringify({ judgements: [{ messageId: 'm1', category: 'action', candidateIssueUrl: 'new', origin: 'automated' }] }), inputTokens: 1, outputTokens: 1 })) },
      taskRepository: { searchOpenTasksMentioning: jest.fn(async () => []), searchOpenTasksRecordingConversation: jest.fn(async () => []), findTaskByExactTitleUpdatedSince, commentOnTask, createTask },
      processedStateRepository: { isProcessed: jest.fn(async () => false), markProcessed: jest.fn(async () => undefined) },
      clock: () => new Date('2026-12-13T12:34:00Z'),
    });
    const result = await useCase.execute({ project: { ...project, automatedNoticeBatchEnabled: true }, triageModel: 'haiku', criteriaText: 'criteria', messages: [message], reserveNewTask: jest.fn(() => true) });
    expect(result.outcomes).toEqual([{ messageKey: 'gmail:m1', outcome: 'recordedToNoticeBatch', issueUrl: 'https://github.com/example-owner/example-tasks/issues/9' }]);
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledTimes(1);
  });
});
