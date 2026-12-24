self.addEventListener('message', (event) => {
  if (event.data?.type !== 'ACTIVATE_WAITING_WORKER_IF_NO_OPEN_PAGE') {
    return;
  }
  const promise = self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clients) => {
      if (
        clients.some(
          (client) =>
            client.type === 'window' && client.id !== event.source?.id,
        )
      ) {
        return;
      }
      return self.skipWaiting();
    });
  event.waitUntil(promise);
});
