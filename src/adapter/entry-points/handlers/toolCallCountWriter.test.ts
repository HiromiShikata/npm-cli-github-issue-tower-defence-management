import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  parseToolCallLogHostname,
  parseToolCallTimeMs,
  readToolCallState,
  writeToolCallCounts,
} from './toolCallCountWriter';

describe('tool call count writer contracts', () => {
  it('uses the last log-opened hostname', () => {
    expect(
      parseToolCallLogHostname(
        'aw phase log-opened 1 first.example.com\naw phase log-opened 2 last.example.com\n',
      ),
    ).toBe('last.example.com');
    expect(parseToolCallLogHostname('ordinary log line\n')).toBeNull();
  });

  it('parses the timestamp from a tool result line', () => {
    expect(
      parseToolCallTimeMs(
        '{"type":"tool_result","timestamp":"2026-12-29T09:00:00.000Z"}',
      ),
    ).toBe(Date.UTC(2026, 11, 29, 9, 0));
    expect(parseToolCallTimeMs('{"type":"tool_result"}')).toBeNull();
  });

  it('returns null for a missing or malformed state file', () => {
    const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-state-'));
    try {
      expect(readToolCallState(dataDirectory)).toBeNull();
      fs.writeFileSync(path.join(dataDirectory, 'tool-call-state.json'), '{');
      expect(readToolCallState(dataDirectory)).toBeNull();
    } finally {
      fs.rmSync(dataDirectory, { recursive: true, force: true });
    }
  });

  it('does not change state when the dashboard data directory is absent', async () => {
    await expect(
      writeToolCallCounts({
        dashboardDataDir: null,
        logDirectory: os.tmpdir(),
      }),
    ).resolves.toBeUndefined();
  });

  it('counts each tool result once across chunk boundaries and appends', async () => {
    const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-data-'));
    const logDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-logs-'));
    try {
      const now = new Date('2026-12-29T12:00:00.000Z');
      const logFile = path.join(logDirectory, 'worker.log');
      const padding = 'x'.repeat(997);
      const toolResultLine = (minutesAgo: number, index: number): string =>
        `{"type":"tool_result","timestamp":"${new Date(now.getTime() - minutesAgo * 60000).toISOString()}","index":${index},"pad":"${padding}"}`;
      const firstBatch = Array.from({ length: 2600 }, (_, index) =>
        toolResultLine(1 + (index % 50), index),
      );
      fs.writeFileSync(
        logFile,
        [
          'aw phase log-opened 1 host-209901',
          ...firstBatch,
          'ordinary line without a tool result',
          '',
        ].join('\n'),
      );
      await writeToolCallCounts({
        dashboardDataDir: dataDirectory,
        logDirectory,
        now,
      });
      const firstState = readToolCallState(dataDirectory);
      expect(firstState?.toolCallTimesMsByHostname['host-209901']).toHaveLength(
        2600,
      );
      expect(firstState?.logs['worker.log']?.offset).toBe(
        fs.statSync(logFile).size,
      );

      const secondBatch = Array.from({ length: 3 }, (_, index) =>
        toolResultLine(2, 2600 + index),
      );
      fs.appendFileSync(logFile, `${secondBatch.join('\n')}\n`);
      await writeToolCallCounts({
        dashboardDataDir: dataDirectory,
        logDirectory,
        now,
      });
      const secondState = readToolCallState(dataDirectory);
      expect(
        secondState?.toolCallTimesMsByHostname['host-209901'],
      ).toHaveLength(2603);
      expect(secondState?.logs['worker.log']?.offset).toBe(
        fs.statSync(logFile).size,
      );
    } finally {
      fs.rmSync(dataDirectory, { recursive: true, force: true });
      fs.rmSync(logDirectory, { recursive: true, force: true });
    }
  });
});
