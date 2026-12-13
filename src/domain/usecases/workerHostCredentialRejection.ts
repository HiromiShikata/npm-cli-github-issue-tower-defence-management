import { redactSecrets } from '../services/secretRedaction';

export const AW_EXIT_CODE_WORKER_HOST_CREDENTIAL_REJECTED = 77;

export type WorkerHostCredentialRejection = {
  hostName: string;
  exitCode: number;
  awStdoutLine: string;
  occurredAt: string;
};

export class WorkerHostCredentialRejectedError extends Error {
  readonly hostName: string;
  readonly exitCode: number;
  readonly awStdoutLine: string;
  readonly occurredAt: string;

  constructor(rejection: WorkerHostCredentialRejection) {
    const redactedAwStdoutLine = redactSecrets(rejection.awStdoutLine);
    const stableMessage = `Worker host ${rejection.hostName} rejected GitHub credential (aw exit ${rejection.exitCode});credential-rejection-requires-immediate-attention-and-reporting-now`;
    super(
      `${stableMessage} aw stdout: ${redactedAwStdoutLine}; occurred at ${rejection.occurredAt}`,
    );
    this.name = 'WorkerHostCredentialRejectedError';
    this.hostName = rejection.hostName;
    this.exitCode = rejection.exitCode;
    this.awStdoutLine = redactedAwStdoutLine;
    this.occurredAt = rejection.occurredAt;
  }
}
