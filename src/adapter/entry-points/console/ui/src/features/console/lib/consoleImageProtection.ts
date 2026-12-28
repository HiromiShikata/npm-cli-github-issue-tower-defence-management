import type { BoardImageProtectionGroup } from './consoleImagePrefetch';

const IMAGE_PROTECT_CONFIRMED_MESSAGE_TYPE = 'console-image-protect-confirmed';
const IMAGE_PROTECT_CONFIRMATION_TIMEOUT_MS = 10_000;

const protectMessageOf = (
  imageProxyUrls: string[],
  boardGroups?: BoardImageProtectionGroup[],
): Record<string, unknown> => ({
  type: 'console-image-protect',
  imageProxyUrls,
  ...(boardGroups === undefined ? {} : { boardGroups }),
});

const protectionAdditionMessageOf = (
  addedProxyUrls: string[],
  boardGroups?: BoardImageProtectionGroup[],
): Record<string, unknown> => ({
  type: 'console-image-protect',
  ...(boardGroups === undefined
    ? { addedImageProxyUrls: addedProxyUrls }
    : { boardGroups }),
});

const readServiceWorkerContainer = (): ServiceWorkerContainer | undefined =>
  typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;

const postToActiveServiceWorker = async (
  message: Record<string, unknown>,
): Promise<void> => {
  const container = readServiceWorkerContainer();
  if (container === undefined) {
    return;
  }
  const registration = await container.ready;
  registration.active?.postMessage(message);
};

const postToActiveServiceWorkerAndAwaitConfirmation = async (
  message: Record<string, unknown>,
): Promise<void> => {
  const container = readServiceWorkerContainer();
  if (container === undefined) {
    return;
  }
  const registration = await container.ready;
  const worker = registration.active;
  if (!worker) {
    return;
  }
  await new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    const finish = (): void => {
      clearTimeout(timer);
      channel.port1.close();
      resolve();
    };
    const timer = setTimeout(finish, IMAGE_PROTECT_CONFIRMATION_TIMEOUT_MS);
    channel.port1.onmessage = (event: MessageEvent<unknown>): void => {
      const data = event.data as { type?: unknown } | null;
      if (data?.type === IMAGE_PROTECT_CONFIRMED_MESSAGE_TYPE) {
        finish();
      }
    };
    worker.postMessage(message, [channel.port2]);
  });
};

export const sendConsoleImageProtectionToServiceWorker = (
  imageProxyUrls: string[],
  boardGroups?: BoardImageProtectionGroup[],
): Promise<void> =>
  postToActiveServiceWorker(protectMessageOf(imageProxyUrls, boardGroups));

export const sendConsoleImageProtectionAdditionToServiceWorker = (
  addedProxyUrls: string[],
  boardGroups?: BoardImageProtectionGroup[],
): Promise<void> =>
  postToActiveServiceWorker(
    protectionAdditionMessageOf(addedProxyUrls, boardGroups),
  );

export const protectConsoleImagesAndAwaitConfirmation = (
  imageProxyUrls: string[],
  boardGroups?: BoardImageProtectionGroup[],
): Promise<void> =>
  postToActiveServiceWorkerAndAwaitConfirmation(
    protectMessageOf(imageProxyUrls, boardGroups),
  );

export const protectAddedConsoleImagesAndAwaitConfirmation = (
  addedProxyUrls: string[],
  boardGroups?: BoardImageProtectionGroup[],
): Promise<void> =>
  postToActiveServiceWorkerAndAwaitConfirmation(
    protectionAdditionMessageOf(addedProxyUrls, boardGroups),
  );
