import {
  AW_EXIT_CODE_WORKER_HOST_CREDENTIAL_REJECTED,
  WorkerHostCredentialRejectedError,
} from './workerHostCredentialRejection';

describe('worker host credential rejection', () => {
  it('exports the dedicated aw exit code', () => {
    expect(AW_EXIT_CODE_WORKER_HOST_CREDENTIAL_REJECTED).toBe(77);
  });

  it('exposes stable identity fields and a message containing the rejection details', () => {
    const first = new WorkerHostCredentialRejectedError({
      hostName: 'worker-a',
      exitCode: 77,
      awStdoutLine: 'gh api rate_limit failed',
      occurredAt: '2026-12-13T00:00:00.000Z',
    });
    const second = new WorkerHostCredentialRejectedError({
      hostName: 'worker-a',
      exitCode: 77,
      awStdoutLine: 'Bad credentials (HTTP 401)',
      occurredAt: '2026-12-13T00:01:00.000Z',
    });

    expect(first.name).toBe('WorkerHostCredentialRejectedError');
    expect(first.hostName).toBe('worker-a');
    expect(first.exitCode).toBe(77);
    expect(first.awStdoutLine).toBe('gh api rate_limit failed');
    expect(first.occurredAt).toBe('2026-12-13T00:00:00.000Z');
    expect(first.message).toContain('worker-a');
    expect(first.message).toContain('77');
    expect(first.message).toContain('gh api rate_limit failed');
    expect(first.message).toContain('2026-12-13T00:00:00.000Z');
    expect(first.message.slice(0, 80)).toBe(second.message.slice(0, 80));
    expect(second.message).toContain('Bad credentials (HTTP 401)');
    expect(second.message).toContain('2026-12-13T00:01:00.000Z');
  });
});
