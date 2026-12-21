import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { CommandInboundMeetingNotesDocumentRepository } from './CommandInboundMeetingNotesDocumentRepository';

const documentUrl = 'https://docs.google.com/document/d/example-doc-id';

describe('CommandInboundMeetingNotesDocumentRepository', () => {
  const runner = (result: {
    stdout: string;
    stderr: string;
    exitCode: number;
  }): LocalCommandRunner => ({
    runCommand: jest.fn(async () => result),
    spawnInteractive: jest.fn(),
  });

  it('runs the configured program with its arguments and document URL', async () => {
    const commandRunner = runner({
      stdout: 'Document text\n',
      stderr: '',
      exitCode: 0,
    });
    const repository = new CommandInboundMeetingNotesDocumentRepository(
      commandRunner,
    );
    await expect(
      repository.readDocumentText({
        command: ['reader', '--format', 'text'],
        documentUrl,
      }),
    ).resolves.toBe('Document text\n');
    expect(commandRunner.runCommand).toHaveBeenCalledWith('reader', [
      '--format',
      'text',
      documentUrl,
    ]);
  });

  it.each([
    {
      command: ['reader'],
      result: { stdout: '', stderr: 'failed', exitCode: 2 },
      reason: 'document reader exited with code 2',
    },
    {
      command: ['reader'],
      result: { stdout: '  ', stderr: '', exitCode: 0 },
      reason: 'document reader returned no text',
    },
    {
      command: [],
      result: { stdout: '', stderr: '', exitCode: 0 },
      reason: 'meeting notes document reader command is empty',
    },
  ])('rejects $reason', async ({ command, result, reason }) => {
    const repository = new CommandInboundMeetingNotesDocumentRepository(
      runner(result),
    );
    await expect(
      repository.readDocumentText({ command, documentUrl }),
    ).rejects.toThrow(reason);
  });
});
