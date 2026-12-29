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
});
