import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InboundWorkNeedGateSkippedMessageRecord } from '../../domain/usecases/adapter-interfaces/InboundWorkNeedGateDecisionLog';
import { NodeFileInboundWorkNeedGateSkippedMessageLog } from './NodeFileInboundWorkNeedGateSkippedMessageLog';

describe('NodeFileInboundWorkNeedGateSkippedMessageLog', () => {
  let directory: string;
  let stateFilePath: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'work-need-gate-skipped-'),
    );
    stateFilePath = path.join(directory, 'nested', 'state.json');
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    {
      name: 'different dates use separate files',
      records: [
        {
          messageId: 'message-1',
          sender: 'sender-1@example.com',
          subject: 'Subject 1',
          receivedAt: '2026-12-24T01:02:03.000Z',
        },
        {
          messageId: 'message-2',
          sender: 'sender-2@example.com',
          subject: 'Subject 2',
          receivedAt: '2026-12-25T01:02:03.000Z',
        },
      ],
    },
    {
      name: 'the same date appends in order',
      records: [
        {
          messageId: 'message-3',
          sender: 'sender-3@example.com',
          subject: 'Subject 3',
          receivedAt: '2026-12-24T03:02:03.000Z',
        },
        {
          messageId: 'message-4',
          sender: 'sender-4@example.com',
          subject: 'Subject 4',
          receivedAt: '2026-12-24T04:02:03.000Z',
        },
      ],
    },
  ])('$name', async ({ records }) => {
    const typedRecords: InboundWorkNeedGateSkippedMessageRecord[] = records;
    const repository = new NodeFileInboundWorkNeedGateSkippedMessageLog(
      stateFilePath,
    );

    for (const record of typedRecords) await repository.append(record);

    const recordsByDate = new Map<
      string,
      InboundWorkNeedGateSkippedMessageRecord[]
    >();
    for (const record of typedRecords) {
      const date = record.receivedAt.slice(0, 10);
      recordsByDate.set(date, [...(recordsByDate.get(date) ?? []), record]);
    }
    for (const [date, expectedRecords] of recordsByDate) {
      const logPath = path.join(
        path.dirname(stateFilePath),
        `work-need-gate-skipped-${date}.jsonl`,
      );
      const contents = fs.readFileSync(logPath, 'utf8');
      expect(contents).toBe(
        `${expectedRecords.map((record) => JSON.stringify(record)).join('\n')}\n`,
      );
      const parsedRecords: unknown[] = contents
        .trimEnd()
        .split('\n')
        .map((line) => {
          const parsed: unknown = JSON.parse(line);
          return parsed;
        });
      expect(parsedRecords).toEqual(expectedRecords);
    }
  });
});
