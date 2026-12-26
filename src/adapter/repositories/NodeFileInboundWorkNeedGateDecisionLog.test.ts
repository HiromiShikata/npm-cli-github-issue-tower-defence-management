import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InboundWorkNeedGateDecisionRecord } from '../../domain/usecases/adapter-interfaces/InboundWorkNeedGateDecisionLog';
import { NodeFileInboundWorkNeedGateDecisionLog } from './NodeFileInboundWorkNeedGateDecisionLog';

describe('NodeFileInboundWorkNeedGateDecisionLog', () => {
  let directory: string;
  let stateFilePath: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'work-need-gate-decision-'),
    );
    stateFilePath = path.join(directory, 'nested', 'state.json');
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('appends each decision as one JSON line in order and creates the directory', async () => {
    const records: InboundWorkNeedGateDecisionRecord[] = [
      {
        messageId: 'message-1',
        sender: 'sender-1@example.com',
        subject: 'Subject 1',
        outcome: 'judged',
        workNeeded: true,
        duty: 'Duty 1',
        reason: 'Reason 1',
        model: 'model-1',
        inputTokens: 3,
        outputTokens: 2,
        latencyMs: 100,
        timestamp: '2026-12-24T01:02:03.000Z',
        error: null,
      },
      {
        messageId: 'message-2',
        sender: 'sender-2@example.com',
        subject: 'Subject 2',
        outcome: 'failed',
        workNeeded: null,
        duty: null,
        reason: null,
        model: 'model-2',
        inputTokens: null,
        outputTokens: null,
        latencyMs: 200,
        timestamp: '2026-12-24T01:02:04.000Z',
        error: 'gate failed',
      },
    ];
    const repository = new NodeFileInboundWorkNeedGateDecisionLog(
      stateFilePath,
    );

    await repository.append(records[0]);
    await repository.append(records[1]);

    const logPath = path.join(
      path.dirname(stateFilePath),
      'work-need-gate-decisions.jsonl',
    );
    const contents = fs.readFileSync(logPath, 'utf8');
    expect(contents).toBe(
      `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
    );
    const parsedRecords: unknown[] = contents
      .trimEnd()
      .split('\n')
      .map((line) => {
        const parsed: unknown = JSON.parse(line);
        return parsed;
      });
    expect(parsedRecords).toEqual(records);
  });
});
