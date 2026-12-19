import type { BoardImageProtectionGroup } from './consoleImagePrefetch';

export const sendConsoleImageProtectionToServiceWorker = async (
  imageProxyUrls: string[],
  boardGroups?: BoardImageProtectionGroup[],
): Promise<void> => {
  const container: ServiceWorkerContainer | undefined =
    typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
  if (container === undefined) {
    return;
  }
  const registration = await container.ready;
  registration.active?.postMessage({
    type: 'console-image-protect',
    imageProxyUrls,
    ...(boardGroups === undefined ? {} : { boardGroups }),
  });
};

export const sendConsoleImageProtectionAdditionToServiceWorker = async (
  addedProxyUrls: string[],
  boardGroups?: BoardImageProtectionGroup[],
): Promise<void> => {
  const container: ServiceWorkerContainer | undefined =
    typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
  if (container === undefined) {
    return;
  }
  const registration = await container.ready;
  registration.active?.postMessage({
    type: 'console-image-protect',
    ...(boardGroups === undefined
      ? { addedImageProxyUrls: addedProxyUrls }
      : { boardGroups }),
  });
};
