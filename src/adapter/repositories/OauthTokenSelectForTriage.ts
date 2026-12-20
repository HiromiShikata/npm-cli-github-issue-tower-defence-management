import type { InboundTriageOauthTokenProvider } from '../../domain/usecases/adapter-interfaces/InboundTriageOauthTokenProvider';
import { resolveTokenListJsonPath } from '../entry-points/handlers/OauthTokenSelectHandler';
import {
  resolveCacheDirectory,
  selectOauthTokenWithMostFreeCapacityFromTokenList,
} from './selectOauthTokenFromTokenList';

export class OauthTokenSelectForTriage implements InboundTriageOauthTokenProvider {
  constructor(
    private readonly tokenListJsonPath: string | null,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
    private readonly logsDirectory?: string,
  ) {}

  selectToken(): string {
    const tokenListJsonPath = resolveTokenListJsonPath(this.tokenListJsonPath);
    if (tokenListJsonPath === null) {
      throw new Error('inbound triage OAuth token source is not configured');
    }
    const nowEpochSeconds = this.now();
    const result = selectOauthTokenWithMostFreeCapacityFromTokenList({
      tokenListJsonPath,
      cacheDirectory: resolveCacheDirectory(null),
      logsDirectory: this.logsDirectory,
      nowEpochSeconds,
    });
    if (result === null || result.selected === null) {
      throw new Error('no usable OAuth token for inbound triage');
    }
    return result.selected.token;
  }
}
