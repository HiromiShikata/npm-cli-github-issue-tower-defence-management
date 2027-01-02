export type PreviousDispatchTokenRecord = {
  tokenFingerprint: string | null;
  lastDispatchEndedAtEpochSeconds: number | null;
  apiErrorEndedAtEpochSeconds?: number | null;
  diagnostic: string | null;
};

export interface PreviousDispatchOauthTokenRepository {
  fingerprintOfToken(token: string): string;
  readPreviousDispatchRecord(sessionName: string): PreviousDispatchTokenRecord;
  writeSelectedTokenFingerprint(
    sessionName: string,
    tokenFingerprint: string,
    nowEpochSeconds: number,
  ): string | null;
  writeApiErrorTokenFingerprint(
    sessionName: string,
    apiErrorTokenFingerprint: string | null,
    nowEpochSeconds: number,
    apiErrorEndedAtEpochSeconds: number | null,
  ): string | null;
}
