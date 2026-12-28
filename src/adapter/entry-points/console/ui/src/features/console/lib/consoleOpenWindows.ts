export type ConsoleServiceWorkerContainer = {
  controller: {
    postMessage: (message: unknown, transfer: Transferable[]) => void;
  } | null;
};

export const isOnlyConsoleWindowOpen = async (
  container: ConsoleServiceWorkerContainer | null,
): Promise<boolean> => {
  if (container === null || container.controller === null) return false;

  const controller = container.controller;
  const channel = new MessageChannel();
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (result: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      channel.port1.close();
      resolve(result);
    };
    channel.port1.onmessage = (event): void => {
      finish(event.data?.count === 1);
    };
    const timeoutId = setTimeout(() => finish(false), 3000);
    try {
      controller.postMessage({ type: 'console-window-count' }, [channel.port2]);
    } catch (cause) {
      console.warn(cause);
      finish(false);
    }
  });
};
