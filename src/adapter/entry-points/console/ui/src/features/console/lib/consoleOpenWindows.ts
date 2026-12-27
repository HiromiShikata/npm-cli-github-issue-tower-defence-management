export type ConsoleServiceWorkerContainer = {
  controller: {
    postMessage: (message: unknown, transfer: Transferable[]) => void;
  } | null;
};

type ConsoleMessagePort = {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
  close: () => void;
};

type ConsoleMessageChannel = {
  port1: ConsoleMessagePort;
  port2: ConsoleMessagePort;
};

const createConsoleMessageChannel = (): ConsoleMessageChannel => {
  if (typeof MessageChannel !== 'undefined') {
    return new MessageChannel() as unknown as ConsoleMessageChannel;
  }
  const firstPort: ConsoleMessagePort = {
    onmessage: null,
    postMessage: () => undefined,
    close: () => undefined,
  };
  const secondPort: ConsoleMessagePort = {
    onmessage: null,
    postMessage: (message: unknown) => {
      firstPort.onmessage?.({ data: message } as MessageEvent);
    },
    close: () => undefined,
  };
  return { port1: firstPort, port2: secondPort };
};

export const isOnlyConsoleWindowOpen = async (
  container: ConsoleServiceWorkerContainer | null,
): Promise<boolean> => {
  if (container === null || container.controller === null) return false;

  const channel = createConsoleMessageChannel();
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
      container.controller?.postMessage({ type: 'console-window-count' }, [
        channel.port2 as unknown as Transferable,
      ]);
    } catch {
      finish(false);
    }
  });
};
