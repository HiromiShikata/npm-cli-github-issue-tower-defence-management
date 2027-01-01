import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { InboundSearchRateLimitError } from '../../domain/services/inboundMessage/inboundSearchRateLimit';
import type { InboundMessage } from '../../domain/entities/inboundMessage/InboundMessage';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';
import { GitHubSearchPacer } from './GitHubSearchPacer';

const noWaitGitHubSearchPacer = new GitHubSearchPacer({
  now: () => 0,
  sleep: async () => undefined,
});

const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';
const coreResetEpochSeconds = 1765767600;

const inboundMessage: InboundMessage = {
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00.000Z',
  subject: 'Example subject',
  body: 'Example body',
  labelIds: [],
  isSentByMailbox: false,
};

const runnerWithIssueBodyLookup = (lookup: {
  stderr: string;
  exitCode: number;
}) => {
  const runCommand = jest.fn(
    async (_program: string, args: string[]) => {
      if (args.includes('rate_limit'))
        return {
          stdout: `${coreResetEpochSeconds}\n`,
          stderr: '',
          exitCode: 0,
        };
      if (args.some((arg) => /^repos\/[^/]+\/[^/]+\/issues\/\d+$/.test(arg)))
        return { stdout: '', stderr: lookup.stderr, exitCode: lookup.exitCode };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    },
  );
  const runner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: () => undefined,
  };
  return { runner, runCommand };
};

describe('GhCliInboundTaskRepository issue body read failures', () => {
  const rateLimitStderr =
    'gh: API rate limit exceeded for installation ID 1. (HTTP 403)\n';
  const plainStderr = 'gh: Not Found (HTTP 404)\n';

  const checks: Array<{
    name: string;
    act: (repository: GhCliInboundTaskRepository) => Promise<unknown>;
  }> = [
    {
      name: 'inboundMessageRecordedOn',
      act: (repository) =>
        repository.inboundMessageRecordedOn?.(issueUrl, inboundMessage) ??
        Promise.resolve(undefined),
    },
    {
      name: 'issueCreatedFromInboundMessage',
      act: (repository) =>
        repository.issueCreatedFromInboundMessage?.(issueUrl, inboundMessage) ??
        Promise.resolve(undefined),
    },
  ];

  it.each(checks)(
    'classifies a rate-limited issue body read during $name as an inbound search rate limit',
    async ({ act }) => {
      const { runner, runCommand } = runnerWithIssueBodyLookup({
        stderr: rateLimitStderr,
        exitCode: 1,
      });
      const error = await act(
        new GhCliInboundTaskRepository(
          runner,
          'hs-test-login',
          undefined,
          noWaitGitHubSearchPacer,
        ),
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InboundSearchRateLimitError);
      expect(
        (error as InboundSearchRateLimitError).resetAtEpochSeconds,
      ).toBe(coreResetEpochSeconds);
      expect((error as Error).message).toContain(rateLimitStderr.trim());
      expect(
        runCommand.mock.calls.some(([, args]) =>
          args.some((arg) => arg.endsWith('/comments')),
        ),
      ).toBe(false);
    },
  );

  it.each(checks)(
    'keeps a non-rate-limit issue body read failure during $name as a plain error',
    async ({ act }) => {
      const { runner } = runnerWithIssueBodyLookup({
        stderr: plainStderr,
        exitCode: 1,
      });
      const error = await act(
        new GhCliInboundTaskRepository(
          runner,
          'hs-test-login',
          undefined,
          noWaitGitHubSearchPacer,
        ),
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(InboundSearchRateLimitError);
      expect((error as Error).message).toContain(plainStderr.trim());
    },
  );
});
