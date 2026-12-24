import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NodeFileInboundStageTimingWriter } from './NodeFileInboundStageTimingWriter';

describe('NodeFileInboundStageTimingWriter', () => {
  it('appends lines in order and creates the missing parent directory', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-stage-timing-'),
    );
    try {
      const filePath = path.join(directory, 'nested', 'timing.jsonl');
      const writer = new NodeFileInboundStageTimingWriter(filePath);
      writer.write('first\n');
      writer.write('second\n');
      expect(fs.readFileSync(filePath, 'utf8')).toBe('first\nsecond\n');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps existing content when separate writers append to the same file', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-stage-timing-'),
    );
    try {
      const filePath = path.join(directory, 'timing.jsonl');
      fs.writeFileSync(filePath, 'existing\n');
      new NodeFileInboundStageTimingWriter(filePath).write('first\n');
      new NodeFileInboundStageTimingWriter(filePath).write('second\n');
      expect(fs.readFileSync(filePath, 'utf8')).toBe(
        'existing\nfirst\nsecond\n',
      );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
