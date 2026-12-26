let enabled = false;
export const enableConsoleWebPush = (): void => {
  enabled = true;
};
export const isConsoleWebPushEnabled = (): boolean => enabled;
export const resetConsoleWebPush = (): void => {
  enabled = false;
};
