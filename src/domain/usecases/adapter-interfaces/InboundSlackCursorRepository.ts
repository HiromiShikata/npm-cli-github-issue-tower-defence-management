import type { SlackCursorMap } from '../../services/inboundMessage/inboundSlackCursor';
export interface InboundSlackCursorRepository {
  read(): Promise<SlackCursorMap>;
  write(cursors: SlackCursorMap): Promise<void>;
}
