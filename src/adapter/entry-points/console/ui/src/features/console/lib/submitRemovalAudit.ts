import { CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST } from '../logic/clientDiagnosticsContract';
import { clientDiagnosticsContext } from './clientDiagnosticsContext';
import { sendClientDiagnostics } from './clientDiagnosticsTransport';
import type { SubmitRemovalAuditRecord } from './durableSubmitQueueStore';
import { durableSubmitQueueStore } from './durableSubmitQueueStore';

export const createSubmitRemovalAuditRecord = (
  actionId: string,
  reason: string,
): SubmitRemovalAuditRecord => ({
  id: clientDiagnosticsContext.createId(),
  type: 'submit_removal_audit',
  actionId,
  reason,
  at: clientDiagnosticsContext.now().toISOString(),
  pageLoadId: clientDiagnosticsContext.pageLoadId,
  bundleVersion: clientDiagnosticsContext.bundleVersion,
});

let submitRemovalAuditFlushing: Promise<void> = Promise.resolve();

const sendPendingSubmitRemovalAudits = async (): Promise<void> => {
  const pending = await durableSubmitQueueStore.listSubmitRemovalAudits();
  for (
    let start = 0;
    start < pending.length;
    start += CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST
  ) {
    const batch = pending.slice(
      start,
      start + CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST,
    );
    await sendClientDiagnostics(batch);
    await durableSubmitQueueStore.deleteSubmitRemovalAudits(
      batch.map((audit) => audit.id),
    );
  }
};

export const flushSubmitRemovalAudits = (): Promise<void> => {
  submitRemovalAuditFlushing = submitRemovalAuditFlushing
    .then(sendPendingSubmitRemovalAudits)
    .catch((cause: unknown) => {
      console.warn(
        'Submit removal audit records were not acknowledged; they stay on the device for the next attempt:',
        cause,
      );
    });
  return submitRemovalAuditFlushing;
};
