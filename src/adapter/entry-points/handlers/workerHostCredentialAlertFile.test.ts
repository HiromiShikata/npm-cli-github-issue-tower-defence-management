import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WORKER_HOST_CREDENTIAL_ALERT_FILE_NAME,
  clearWorkerHostCredentialAlert,
  readWorkerHostCredentialAlert,
  writeWorkerHostCredentialAlert,
} from './workerHostCredentialAlertFile';

describe('worker host credential alert file', () => {
  it('round-trips an alert and clears it including when already missing', () => {
    const directory = mkdtempSync(join(tmpdir(), 'worker-host-alert-'));
    const rejection = {
      hostName: 'worker-a',
      exitCode: 77,
      awStdoutLine: 'Bad credentials (HTTP 401)',
      occurredAt: '2026-12-13T00:00:00.000Z',
    };

    try {
      writeWorkerHostCredentialAlert(directory, rejection);
      expect(readWorkerHostCredentialAlert(directory)).toEqual(rejection);
      expect(
        readFileSync(
          join(directory, WORKER_HOST_CREDENTIAL_ALERT_FILE_NAME),
          'utf8',
        ),
      ).toContain('worker-a');
      clearWorkerHostCredentialAlert(directory);
      expect(readWorkerHostCredentialAlert(directory)).toBeNull();
      expect(() => clearWorkerHostCredentialAlert(directory)).not.toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    { name: 'missing', content: null },
    { name: 'invalid JSON', content: '{invalid' },
    {
      name: 'invalid object',
      content: JSON.stringify({ hostName: 'worker-a' }),
    },
  ])('returns null for $name alert content', ({ content }) => {
    const directory = mkdtempSync(join(tmpdir(), 'worker-host-alert-'));
    try {
      if (content !== null) {
        const path = join(directory, WORKER_HOST_CREDENTIAL_ALERT_FILE_NAME);
        writeFileSync(path, content);
      }
      expect(readWorkerHostCredentialAlert(directory)).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
