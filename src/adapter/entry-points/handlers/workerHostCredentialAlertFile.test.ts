import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redactSecrets } from '../../../domain/services/secretRedaction';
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

  it('returns null without logging when the alert file is missing', () => {
    const directory = mkdtempSync(join(tmpdir(), 'worker-host-alert-'));
    const consoleError = jest.spyOn(console, 'error');

    try {
      expect(readWorkerHostCredentialAlert(directory)).toBeNull();
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('returns null and logs the alert path when the alert file cannot be read', () => {
    const directory = mkdtempSync(join(tmpdir(), 'worker-host-alert-'));
    const alertFilePath = join(
      directory,
      WORKER_HOST_CREDENTIAL_ALERT_FILE_NAME,
    );
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    try {
      mkdirSync(alertFilePath);

      expect(readWorkerHostCredentialAlert(directory)).toBeNull();
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0]?.[0]).toContain(alertFilePath);
    } finally {
      consoleError.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    { name: 'invalid JSON', content: '{invalid' },
    {
      name: 'valid non-rejection object',
      content: JSON.stringify({ hostName: 'worker-a' }),
    },
  ])('returns null and logs once for $name', ({ content }) => {
    const directory = mkdtempSync(join(tmpdir(), 'worker-host-alert-'));
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    try {
      writeFileSync(
        join(directory, WORKER_HOST_CREDENTIAL_ALERT_FILE_NAME),
        content,
      );

      expect(readWorkerHostCredentialAlert(directory)).toBeNull();
      expect(consoleError).toHaveBeenCalledTimes(1);
    } finally {
      consoleError.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('stores a redacted awStdoutLine when writing an alert', () => {
    const directory = mkdtempSync(join(tmpdir(), 'worker-host-alert-'));
    const rawToken = ['gh', 'p', '_', 'x'.repeat(36)].join('');
    const rawLine = `Bad credentials: ${rawToken}`;

    try {
      writeWorkerHostCredentialAlert(directory, {
        hostName: 'worker-a',
        exitCode: 77,
        awStdoutLine: rawLine,
        occurredAt: '2026-12-13T00:00:00.000Z',
      });

      const storedContent = readFileSync(
        join(directory, WORKER_HOST_CREDENTIAL_ALERT_FILE_NAME),
        'utf8',
      );
      expect(JSON.parse(storedContent)).toEqual(
        expect.objectContaining({ awStdoutLine: redactSecrets(rawLine) }),
      );
      expect(storedContent).not.toContain(rawToken);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not throw when clearing an alert file that is missing', () => {
    const directory = mkdtempSync(join(tmpdir(), 'worker-host-alert-'));

    try {
      expect(() => clearWorkerHostCredentialAlert(directory)).not.toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
