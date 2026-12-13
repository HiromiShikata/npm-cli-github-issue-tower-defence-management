import type { InboundSlackCursorRepository } from '../../domain/usecases/adapter-interfaces/InboundSlackCursorRepository';
import type { SlackCursorMap } from '../../domain/services/inboundMessage/inboundSlackCursor';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
const isCursorMap = (value: unknown): value is SlackCursorMap =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((entry) => typeof entry === 'string');
export class NodeFileInboundSlackCursorRepository implements InboundSlackCursorRepository {
  constructor(private readonly filePath: string) {}
  async read(): Promise<SlackCursorMap> {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return {};
    if (!isCursorMap(value))
      throw new Error(
        `inbound Slack cursor has an unexpected shape: ${this.filePath}`,
      );
    return value;
  }
  async write(cursors: SlackCursorMap): Promise<void> {
    await writeJsonFileAtomically(this.filePath, cursors);
  }
}
