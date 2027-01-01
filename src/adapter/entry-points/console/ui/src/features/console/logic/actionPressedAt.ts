export const withActionPressedAt = (
  requestBody: Record<string, unknown>,
  pressedAtMs: number,
): Record<string, unknown> => ({
  ...requestBody,
  pressedAt: new Date(pressedAtMs).toISOString(),
});
