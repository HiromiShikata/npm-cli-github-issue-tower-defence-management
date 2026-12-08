export const sendConsoleImageProtectionToServiceWorker = async (
  imageProxyUrls: string[],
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
  });
};
