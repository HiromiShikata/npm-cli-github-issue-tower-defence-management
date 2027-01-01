// Adds the time the owner pressed the button to the request body, so the
// server can comment that time instead of the time it refused the write.
export const withActionPressedAt = (
  requestBody: Record<string, unknown>,
  pressedAtMs: number,
): Record<string, unknown> => ({
  ...requestBody,
  pressedAt: new Date(pressedAtMs).toISOString(),
});
