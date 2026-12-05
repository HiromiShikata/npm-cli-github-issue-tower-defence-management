import type { PreviousDispatchOauthTokenRepository } from '../../domain/usecases/adapter-interfaces/PreviousDispatchOauthTokenRepository';
import {
  readPreviousDispatchRecord,
  tokenFingerprintOf,
  writeSelectedTokenFingerprint,
} from '../entry-points/handlers/previousDispatchOauthToken';

export class FileSystemPreviousDispatchOauthTokenRepository implements PreviousDispatchOauthTokenRepository {
  constructor(private readonly recordPath: string) {}

  fingerprintOfToken = (token: string): string => tokenFingerprintOf(token);

  readPreviousDispatchRecord = (sessionName: string) =>
    readPreviousDispatchRecord(this.recordPath, sessionName);

  writeSelectedTokenFingerprint = (
    sessionName: string,
    tokenFingerprint: string,
    nowEpochSeconds: number,
  ): string | null =>
    writeSelectedTokenFingerprint(
      this.recordPath,
      sessionName,
      tokenFingerprint,
      nowEpochSeconds,
    );
}
