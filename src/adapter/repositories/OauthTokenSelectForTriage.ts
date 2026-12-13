import type { InboundTriageOauthTokenProvider } from '../../domain/usecases/adapter-interfaces/InboundTriageOauthTokenProvider';
import {
  resolveCacheDirectory,
  selectOauthTokenFromTokenList,
} from './selectOauthTokenFromTokenList';

export class OauthTokenSelectForTriage implements InboundTriageOauthTokenProvider {
  constructor(
    private readonly tokenListJsonPath: string,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
    private readonly logsDirectory?: string,
  ) {}

  selectToken(): string {
    const nowEpochSeconds = this.now();
    const result = selectOauthTokenFromTokenList({
      tokenListJsonPath: this.tokenListJsonPath,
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
