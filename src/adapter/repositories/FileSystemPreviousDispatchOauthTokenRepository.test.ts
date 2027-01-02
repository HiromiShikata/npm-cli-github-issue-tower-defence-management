import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileSystemPreviousDispatchOauthTokenRepository } from './FileSystemPreviousDispatchOauthTokenRepository';
import {
  previousDispatchRecordPathOf,
  readPreviousDispatchRecord,
  tokenFingerprintOf,
} from '../entry-points/handlers/previousDispatchOauthToken';

describe('FileSystemPreviousDispatchOauthTokenRepository', () => {
  it('writes and reads an API error token fingerprint through the repository', () => {
    const temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'previous-dispatch-repository-'),
    );
    try {
      const recordPath = previousDispatchRecordPathOf(temporaryDirectory);
      const repository = new FileSystemPreviousDispatchOauthTokenRepository(
        recordPath,
      );
      const sessionName = 'https://github.com/example/repo/issues/1/agent';
      const fingerprint = tokenFingerprintOf('fake-repository-token');

      expect(
        repository.writeApiErrorTokenFingerprint(
          sessionName,
          fingerprint,
          2_000_000,
          1_996_400,
        ),
      ).toBeNull();
      expect(repository.readPreviousDispatchRecord(sessionName)).toMatchObject({
        tokenFingerprint: fingerprint,
        apiErrorTokenFingerprint: fingerprint,
        apiErrorEndedAtEpochSeconds: 1_996_400,
      });
      expect(readPreviousDispatchRecord(recordPath, sessionName)).toMatchObject(
        {
          apiErrorTokenFingerprint: fingerprint,
          apiErrorEndedAtEpochSeconds: 1_996_400,
        },
      );
    } finally {
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });
});
