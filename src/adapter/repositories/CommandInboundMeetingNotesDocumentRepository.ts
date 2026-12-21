import type { InboundMeetingNotesDocumentRepository } from '../../domain/usecases/adapter-interfaces/InboundMeetingNotesDocumentRepository';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

export class CommandInboundMeetingNotesDocumentRepository implements InboundMeetingNotesDocumentRepository {
  constructor(private readonly commandRunner: LocalCommandRunner) {}

  async readDocumentText(input: {
    command: readonly string[];
    documentUrl: string;
  }): Promise<string> {
    if (input.command.length === 0)
      throw new Error('meeting notes document reader command is empty');
    const result = await this.commandRunner.runCommand(input.command[0], [
      ...input.command.slice(1),
      input.documentUrl,
    ]);
    if (result.exitCode !== 0)
      throw new Error(`document reader exited with code ${result.exitCode}`);
    if (result.stdout.trim() === '')
      throw new Error('document reader returned no text');
    return result.stdout;
  }
}
