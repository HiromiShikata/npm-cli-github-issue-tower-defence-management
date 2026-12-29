import { INBOUND_TRIAGE_PROMPT_MAX_BYTES } from '../../domain/services/inboundMessage/inboundTriage';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type {
  InboundTriageRepository,
  InboundTriageRunResult,
} from '../../domain/usecases/adapter-interfaces/InboundTriageRepository';
import type { InboundTriageOauthTokenProvider } from '../../domain/usecases/adapter-interfaces/InboundTriageOauthTokenProvider';

const CLAUDE_TRIAGE_TIMEOUT_MILLISECONDS = 120000;

const TRIAGE_SYSTEM_PROMPT =
  'You classify inbound messages. Output only the JSON object the user prompt asks for, with no prose and no code fence.';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const numberOrZero = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

export const parseClaudeCliJsonOutput = (
  stdout: string,
): InboundTriageRunResult => {
  const parsed: unknown = JSON.parse(stdout);
  if (!isRecord(parsed) || parsed.is_error === true) {
    throw new Error('claude print mode returned an error result');
  }
  if (typeof parsed.result !== 'string') {
    throw new Error('claude print mode result has no text');
  }
  const usage = isRecord(parsed.usage) ? parsed.usage : {};
  return {
    rawText: parsed.result,
    inputTokens:
      numberOrZero(usage.input_tokens) +
      numberOrZero(usage.cache_creation_input_tokens) +
      numberOrZero(usage.cache_read_input_tokens),
    outputTokens: numberOrZero(usage.output_tokens),
  };
};

export class ClaudeCliInboundTriageRepository implements InboundTriageRepository {
  constructor(
    private readonly commandRunner: LocalCommandRunner,
    private readonly tokenProvider: InboundTriageOauthTokenProvider,
  ) {}

  async runTriage(input: {
    model: string;
    prompt: string;
  }): Promise<InboundTriageRunResult> {
    if (
      Buffer.byteLength(input.prompt, 'utf8') > INBOUND_TRIAGE_PROMPT_MAX_BYTES
    ) {
      throw new Error('triage prompt exceeds the single-argument size limit');
    }
    let token: string;
    try {
      token = this.tokenProvider.selectToken();
    } catch (cause: unknown) {
      const causeMessage =
        cause instanceof Error
          ? cause.message.replace(
              /\b[A-Za-z0-9][A-Za-z0-9_-]{11,}\b/g,
              '[redacted]',
            )
          : 'unknown cause';
      const selectionError = new Error(
        `inbound triage OAuth token could not be selected: ${causeMessage}`,
      );
      throw selectionError;
    }
    const workingDirectory = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'inbound-triage-'),
    );
    let result: Awaited<ReturnType<LocalCommandRunner['runCommand']>>;
    const commandOptions = {
      cwd: workingDirectory,
      timeout: CLAUDE_TRIAGE_TIMEOUT_MILLISECONDS,
      env: { CLAUDE_CODE_OAUTH_TOKEN: token },
      unsetEnvNames: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    };
    Object.defineProperty(commandOptions, 'cwd', { enumerable: false });
    try {
      result = await this.commandRunner
        .runCommand(
          'claude',
          [
            '-p',
            input.prompt,
            '--model',
            input.model,
            '--tools',
            '',
            '--no-session-persistence',
            '--output-format',
            'json',
            '--system-prompt',
            TRIAGE_SYSTEM_PROMPT,
            '--setting-sources',
            '',
            '--disable-slash-commands',
            '--strict-mcp-config',
          ],
          commandOptions,
        )
        .catch(() => {
          throw new Error(
            'claude print mode did not finish; the error detail is withheld because it echoes the prompt',
          );
        });
    } finally {
      await fs.promises.rm(workingDirectory, { recursive: true, force: true });
    }
    if (result.exitCode !== 0) {
      throw new Error(`claude print mode exited with ${result.exitCode}`);
    }
    return parseClaudeCliJsonOutput(result.stdout);
  }
}
