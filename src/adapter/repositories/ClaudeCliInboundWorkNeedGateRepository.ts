import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundTriageOauthTokenProvider } from '../../domain/usecases/adapter-interfaces/InboundTriageOauthTokenProvider';
import type { InboundWorkNeedGateRepository } from '../../domain/usecases/adapter-interfaces/InboundWorkNeedGateRepository';

const CLAUDE_WORK_NEED_GATE_TIMEOUT_MILLISECONDS = 120000;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const numberOrZero = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

export class ClaudeCliInboundWorkNeedGateRepository implements InboundWorkNeedGateRepository {
  constructor(
    private readonly commandRunner: LocalCommandRunner,
    private readonly tokenProvider: InboundTriageOauthTokenProvider,
    private readonly clock: () => number = Date.now,
  ) {}

  async judge(request: Parameters<InboundWorkNeedGateRepository['judge']>[0]) {
    const token = this.tokenProvider.selectToken();
    const startedAt = this.clock();
    const workingDirectory = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'inbound-work-need-gate-'),
    );
    let result: Awaited<ReturnType<LocalCommandRunner['runCommand']>>;
    const commandOptions = {
      cwd: workingDirectory,
      timeout: CLAUDE_WORK_NEED_GATE_TIMEOUT_MILLISECONDS,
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
            request.userPrompt,
            '--model',
            request.model,
            '--tools',
            '',
            '--no-session-persistence',
            '--output-format',
            'json',
            '--system-prompt',
            request.systemPrompt,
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
    if (result.exitCode !== 0)
      throw new Error(`claude print mode exited with ${result.exitCode}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      throw new Error('claude print mode returned invalid JSON');
    }
    if (
      !isRecord(parsed) ||
      parsed.is_error === true ||
      typeof parsed.result !== 'string'
    )
      throw new Error('claude print mode returned an error result');
    const usage = isRecord(parsed.usage) ? parsed.usage : {};
    return {
      text: parsed.result,
      inputTokens:
        numberOrZero(usage.input_tokens) +
        numberOrZero(usage.cache_creation_input_tokens) +
        numberOrZero(usage.cache_read_input_tokens),
      outputTokens: numberOrZero(usage.output_tokens),
      latencyMs: this.clock() - startedAt,
    };
  }
}
