import fs from 'node:fs';
import path from 'node:path';
import type { InboundStageTimingWriter } from '../../domain/usecases/adapter-interfaces/InboundStageTimingWriter';

export class NodeFileInboundStageTimingWriter implements InboundStageTimingWriter {
  constructor(private readonly filePath: string) {}

  write(line: string): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.appendFileSync(this.filePath, line);
  }
}
