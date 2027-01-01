const UTC_ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

// The time the owner pressed the button, as the screen sent it. The server keeps
// its own receipt time instead when the request has no press time, the press
// time cannot be read, or the press time is later than the server clock.
export const pressedAtOf = (
  body: Record<string, unknown>,
  receivedAt: string,
  nowMs: number,
): string => {
  const value = body.pressedAt;
  if (typeof value !== 'string' || !UTC_ISO_TIMESTAMP.test(value))
    return receivedAt;
  const pressedMs = Date.parse(value);
  if (Number.isNaN(pressedMs) || pressedMs > nowMs) return receivedAt;
  return new Date(pressedMs).toISOString();
};
