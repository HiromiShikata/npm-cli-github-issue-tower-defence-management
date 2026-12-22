import type {
  InboundActivityRepository,
  InboundActivityWindow,
  InboundActivityReadResult,
} from '../../domain/usecases/adapter-interfaces/InboundActivityRepository';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { parseInboundActivityLines } from '../../domain/services/inboundMessage/inboundActivityLines';

export class CommandInboundActivityRepository implements InboundActivityRepository {
  constructor(
    private readonly commandRunner: LocalCommandRunner,
    private readonly command: string,
  ) {}
  async readActivity(
    window: InboundActivityWindow,
  ): Promise<InboundActivityReadResult> {
    try {
      const result = await this.commandRunner.runCommand(
        'sh',
        [
          '-c',
          `${this.command} --since "$1" --until "$2"`,
          'sh',
          window.sinceIso,
          window.untilIso,
        ],
        { timeout: 60000 },
      );
      if (result.exitCode !== 0)
        return {
          records: [],
          problems: [`activity command exited with code ${result.exitCode}`],
        };
      return parseInboundActivityLines(result.stdout);
    } catch (error) {
      return {
        records: [],
        problems: [
          `activity command failed: ${error instanceof Error ? error.message : String(error)}`,
        ],
      };
    }
  }
}
