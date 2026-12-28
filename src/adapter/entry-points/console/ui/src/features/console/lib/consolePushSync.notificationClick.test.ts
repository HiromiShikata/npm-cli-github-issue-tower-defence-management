import { handleConsoleNotificationClick } from './consolePushSync';

const scope = 'https://console.example.test/';

const createWindowClient = (url: string) => {
  const focus = jest.fn(async () => undefined);
  const navigate = jest.fn(async () => undefined);
  return { url, focus, navigate };
};

const createInput = (windows: ReturnType<typeof createWindowClient>[]) => {
  const notification = { close: jest.fn() };
  const matchAll = jest.fn(async () => windows);
  const openWindow = jest.fn(async (_url: string) => undefined);
  return {
    input: {
      notification,
      scope,
      clients: { matchAll },
      openWindow,
    },
    notification,
    matchAll,
    openWindow,
  };
};

describe('handleConsoleNotificationClick', () => {
  it('closes the notification and focuses an open console window without navigating or reloading it', async () => {
    const openConsole = createWindowClient(`${scope}`);
    const { input, notification, matchAll, openWindow } = createInput([
      openConsole,
    ]);

    await handleConsoleNotificationClick(input);

    expect(notification.close).toHaveBeenCalledTimes(1);
    expect(matchAll).toHaveBeenCalledWith({
      type: 'window',
      includeUncontrolled: true,
    });
    expect(openConsole.focus).toHaveBeenCalledTimes(1);
    expect(openConsole.navigate).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('opens the console root in a new window when no window is open', async () => {
    const { input, notification, openWindow } = createInput([]);

    await handleConsoleNotificationClick(input);

    expect(notification.close).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledWith(scope);
  });

  it('focuses an open window of another path on the same origin without navigating it', async () => {
    const otherPath = createWindowClient(
      `https://console.example.test/projects/some-project?tab=stories`,
    );
    const { input, openWindow } = createInput([otherPath]);

    await handleConsoleNotificationClick(input);

    expect(otherPath.focus).toHaveBeenCalledTimes(1);
    expect(otherPath.navigate).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('ignores a window of another origin and opens the console root', async () => {
    const otherOrigin = createWindowClient('https://other.example.test/');
    const { input, openWindow } = createInput([otherOrigin]);

    await handleConsoleNotificationClick(input);

    expect(otherOrigin.focus).not.toHaveBeenCalled();
    expect(otherOrigin.navigate).not.toHaveBeenCalled();
    expect(openWindow).toHaveBeenCalledWith(scope);
  });

  it('opens the console root when focusing the matching window is rejected', async () => {
    const unfocusable = createWindowClient(`${scope}`);
    unfocusable.focus.mockRejectedValueOnce(new Error('focus refused'));
    const { input, openWindow } = createInput([unfocusable]);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await expect(
        handleConsoleNotificationClick(input),
      ).resolves.toBeUndefined();

      expect(unfocusable.focus).toHaveBeenCalledTimes(1);
      expect(unfocusable.navigate).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        'Console push notification could not focus the open console window:',
        new Error('focus refused'),
      );
      expect(openWindow).toHaveBeenCalledWith(scope);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('rejects when opening the console window is rejected, after closing the notification', async () => {
    const { input, notification, openWindow } = createInput([]);
    openWindow.mockRejectedValueOnce(new Error('open window refused'));

    await expect(handleConsoleNotificationClick(input)).rejects.toThrow(
      'open window refused',
    );

    expect(notification.close).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledWith(scope);
  });
});
