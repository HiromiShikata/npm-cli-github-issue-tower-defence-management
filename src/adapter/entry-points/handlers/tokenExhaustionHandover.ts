import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  DEFAULT_TOKEN_EXHAUSTION_HANDOVER_ACTION_COOLDOWN_SECONDS,
  TokenExhaustionHandoverUseCase,
} from '../../../domain/usecases/TokenExhaustionHandoverUseCase';
import {
  defaultHandoverStateFilePath,
  FileHandoverStateRepository,
} from '../../repositories/FileHandoverStateRepository';
import { GitHubIssueCheckpointRepository } from '../../repositories/GitHubIssueCheckpointRepository';
import { NodeProcessSignalRepository } from '../../repositories/NodeProcessSignalRepository';
import { NodeTmuxSessionRepository } from '../../repositories/NodeTmuxSessionRepository';
import { ProcClaudeHandoverSessionRepository } from '../../repositories/ProcClaudeHandoverSessionRepository';
import { RateLimitSnapshotRepository } from '../../repositories/RateLimitSnapshotRepository';

export type TokenExhaustionHandoverParams = {
  enabled: boolean;
  tokenListJsonPath: string | null;
  handoverMessage?: string | null;
  bareNameLeaderHandoverMessage?: string | null;
  tokenRateLimitSnapshotBaseDir?: string | null;
  handoverActionCooldownSeconds?: number | null;
  stateFilePath?: string | null;
  localCommandRunner: LocalCommandRunner;
  now: Date;
};

export const handleTokenExhaustionHandover = async (
  params: TokenExhaustionHandoverParams,
): Promise<void> => {
  const {
    enabled,
    tokenListJsonPath,
    tokenRateLimitSnapshotBaseDir,
    handoverActionCooldownSeconds,
    stateFilePath,
    localCommandRunner,
    now,
  } = params;

  if (tokenListJsonPath === null) {
    console.log(
      'Token exhaustion handover: skipped (no claudeCodeOauthTokenListJsonPath configured).',
    );
    return;
  }

  const snapshotRepository = new RateLimitSnapshotRepository(
    tokenListJsonPath,
    tokenRateLimitSnapshotBaseDir ?? undefined,
  );
  const stateRepository = new FileHandoverStateRepository(
    stateFilePath ?? defaultHandoverStateFilePath(),
  );
  const useCase = new TokenExhaustionHandoverUseCase(
    new ProcClaudeHandoverSessionRepository(),
    snapshotRepository,
    new NodeTmuxSessionRepository(localCommandRunner),
    new NodeProcessSignalRepository(),
    new GitHubIssueCheckpointRepository(process.env.GH_TOKEN ?? ''),
    stateRepository,
  );

  const result = await useCase.run({
    enabled,
    state: stateRepository.load(),
    now,
    handoverActionCooldownSeconds:
      handoverActionCooldownSeconds ??
      DEFAULT_TOKEN_EXHAUSTION_HANDOVER_ACTION_COOLDOWN_SECONDS,
  });

  stateRepository.save(result.state);
};
