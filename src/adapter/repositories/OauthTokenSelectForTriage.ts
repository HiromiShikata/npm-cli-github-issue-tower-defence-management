import {
  CL_SCRIPT_OAUTH_TOKEN_SELECTION_THRESHOLDS,
  OauthTokenSelectUseCase,
} from '../../domain/usecases/OauthTokenSelectUseCase';
import { cacheDir } from '../proxy/RateLimitCache';
import { loadTokenEntries } from '../proxy/TokenListLoader';
import type { InboundTriageOauthTokenProvider } from '../../domain/usecases/adapter-interfaces/InboundTriageOauthTokenProvider';
import { buildOauthTokenCandidates } from './buildOauthTokenCandidates';

export class OauthTokenSelectForTriage implements InboundTriageOauthTokenProvider {
  constructor(
    private readonly tokenListJsonPath: string,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  selectToken(): string {
    const entries = loadTokenEntries(this.tokenListJsonPath);
    if (entries === null) {
      throw new Error('no usable OAuth token for inbound triage');
    }
    const nowEpochSeconds = this.now();
    const candidates = buildOauthTokenCandidates(
      entries,
      cacheDir(),
      nowEpochSeconds,
    );
    const result = new OauthTokenSelectUseCase().run(
      candidates,
      nowEpochSeconds,
      Math.random,
      CL_SCRIPT_OAUTH_TOKEN_SELECTION_THRESHOLDS,
    );
    if (result.selected === null) {
      throw new Error('no usable OAuth token for inbound triage');
    }
    return result.selected.token;
  }
}
