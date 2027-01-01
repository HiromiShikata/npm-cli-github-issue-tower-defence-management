import type { BoardImageProtectionGroup } from './consoleImagePrefetch';

export const sendConsoleImageProtectionToServiceWorker = async (
  imageProxyUrls: string[],
  boardGroups?: BoardImageProtectionGroup[],
): Promise<boolean | void> => {
  const container: ServiceWorkerContainer | undefined =
    typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
  if (container === undefined) {
    return;
  }
  const registration = await container.ready;
  if (boardGroups === undefined) {
    registration.active?.postMessage({
      type: 'console-image-protect',
      imageProxyUrls,
    });
    return;
  }
  if (registration.active === null) {
    return false;
  }
  const channel = new MessageChannel();
  const result = new Promise<boolean>((resolve) => {
    channel.port1.onmessage = (event) => {
      resolve(event.data?.written === true);
      channel.port1.close();
    };
  });
  registration.active.postMessage(
    { type: 'console-image-protect', imageProxyUrls, boardGroups },
    [channel.port2],
  );
  return result;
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
